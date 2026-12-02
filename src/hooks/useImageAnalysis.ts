import { useEffect, useRef, useState } from "react";

import type { HistogramData, PeakingColor, PeakingSensitivity } from "../analysisMath";
import type { AnalysisFallbackRequest, AnalysisNeedBytes, AnalysisRequest, WorkerResponse } from "../analysisProtocol";
import { getDecodedFull } from "../imageCache";

export interface AnalysisMask {
  /** URL of the image this mask was built from. */
  source: string;
  bitmap: ImageBitmap;
  width: number;
  height: number;
}

export interface AnalysisState {
  histogram: HistogramData | null;
  /** Clipping mask: pure white, single channel highlights and crushed shadows. */
  mask: AnalysisMask | null;
  /** Focus peaking outline. */
  peaking: AnalysisMask | null;
  analysing: boolean;
  error: string | null;
}

interface Options {
  /** Displayed image URL (`blob:` for the fast tier, `preview://` for the full one). */
  url: string | null;
  tier: string | null;
  /** Sidebar, clipping or peaking is on. When all are off nothing runs at all. */
  enabled: boolean;
  wantClipping: boolean;
  wantPeaking: boolean;
  peakingColor: PeakingColor;
  peakingSensitivity: PeakingSensitivity;
  sampleLongEdge?: number;
  clippingLongEdge?: number;
  peakingLongEdge?: number;
  /** Wait this long before analysing, so flying through photos costs nothing. */
  delay?: number;
}

const HISTOGRAM_CACHE_LIMIT = 8;
const EMPTY: AnalysisState = { histogram: null, mask: null, peaking: null, analysing: false, error: null };

function describe(cause: unknown): string {
  if (cause instanceof Error) return cause.message;
  return typeof cause === "string" ? cause : String(cause);
}

function closeMask(mask: AnalysisMask | null): null {
  mask?.bitmap.close();
  return null;
}

/**
 * Pixels for the worker fallback: the page's own `fetch` first (works for
 * `blob:` and, on most WebView2 builds, for `preview://`), then the `<img>` the
 * viewer already decoded and keeps in `imageCache`.
 */
async function loadBitmap(url: string): Promise<ImageBitmap | null> {
  try {
    const response = await fetch(url);
    if (response.ok) return await createImageBitmap(await response.blob());
  } catch {
    /* custom schemes may refuse fetch() from the page as well */
  }

  const decoded = getDecodedFull(url);
  if (decoded) return await createImageBitmap(decoded);
  return null;
}

/**
 * Keeps the histogram, the clipping mask and the focus peaking overlay of the
 * displayed image.
 *
 * All pixel work happens in `analysisWorker.ts`; the main thread only stores
 * counters and hands transferable bitmaps to canvases. Decoded pixels are cached
 * inside the worker, so changing the peaking colour or sensitivity re-analyses
 * immediately (0 ms debounce) without touching the disk again.
 */
export function useImageAnalysis({
  url,
  tier,
  enabled,
  wantClipping,
  wantPeaking,
  peakingColor,
  peakingSensitivity,
  sampleLongEdge = 1024,
  clippingLongEdge = 4096,
  peakingLongEdge = 2048,
  delay = 120,
}: Options): AnalysisState {
  const [state, setState] = useState<AnalysisState>(EMPTY);
  const workerRef = useRef<Worker | null>(null);
  const requestIdRef = useRef(0);
  const cacheRef = useRef(new Map<string, HistogramData>());
  const maskRef = useRef<AnalysisMask | null>(null);
  const peakingRef = useRef<AnalysisMask | null>(null);
  const lastUrlRef = useRef<string | null>(null);

  useEffect(() => {
    const worker = new Worker(new URL("../analysisWorker.ts", import.meta.url), { type: "module" });
    workerRef.current = worker;

    /** The worker could not read the URL: hand it decoded pixels instead. */
    const supplyPixels = async (notice: AnalysisNeedBytes): Promise<void> => {
      if (notice.id !== requestIdRef.current) return;

      try {
        const bitmap = await loadBitmap(notice.url);
        if (!bitmap) throw new Error("無法取得影像資料");

        const target = workerRef.current;
        if (!target || notice.id !== requestIdRef.current) {
          bitmap.close();
          return;
        }

        const message: AnalysisFallbackRequest = {
          kind: "fallback",
          id: notice.id,
          key: notice.key,
          url: notice.url,
          bitmap,
        };
        target.postMessage(message, [bitmap]);
      } catch (cause) {
        setState((current) => ({
          ...current,
          analysing: false,
          error: `無法讀取影像像素：${describe(cause)}`,
        }));
      }
    };

    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const response = event.data;

      if (response.kind === "needBytes") {
        void supplyPixels(response);
        return;
      }

      if (response.id !== requestIdRef.current) {
        response.mask?.close();
        response.peaking?.close();
        return;
      }

      if (response.error || !response.bins) {
        response.mask?.close();
        response.peaking?.close();
        setState((current) => ({ ...current, analysing: false, error: response.error ?? "分析失敗" }));
        return;
      }

      const histogram: HistogramData = {
        red: response.bins.red,
        green: response.bins.green,
        blue: response.bins.blue,
        luma: response.bins.luma,
        total: response.bins.total,
        clippedHigh: response.bins.clippedHigh,
        clippedLow: response.bins.clippedLow,
        clippedAny: response.bins.clippedAny,
        clippedRed: response.bins.clippedRed,
        clippedGreen: response.bins.clippedGreen,
        clippedBlue: response.bins.clippedBlue,
      };

      const cache = cacheRef.current;
      cache.delete(response.key);
      cache.set(response.key, histogram);
      while (cache.size > HISTOGRAM_CACHE_LIMIT) {
        const oldest = cache.keys().next();
        if (oldest.done) break;
        cache.delete(oldest.value);
      }

      maskRef.current?.bitmap.close();
      maskRef.current = response.mask
        ? { source: response.url, bitmap: response.mask, width: response.maskWidth, height: response.maskHeight }
        : null;

      peakingRef.current?.bitmap.close();
      peakingRef.current = response.peaking
        ? {
            source: response.url,
            bitmap: response.peaking,
            width: response.peakingWidth,
            height: response.peakingHeight,
          }
        : null;

      setState({
        histogram,
        mask: maskRef.current,
        peaking: peakingRef.current,
        analysing: false,
        error: null,
      });
    };

    worker.onerror = () => {
      setState((current) => ({ ...current, analysing: false, error: "分析 Worker 發生錯誤" }));
    };

    return () => {
      worker.terminate();
      workerRef.current = null;
      maskRef.current = closeMask(maskRef.current);
      peakingRef.current = closeMask(peakingRef.current);
    };
  }, []);

  useEffect(() => {
    const worker = workerRef.current;

    // Nothing to analyse: release both overlays so nothing stale lingers.
    if (!enabled || !url) {
      requestIdRef.current += 1;
      maskRef.current = closeMask(maskRef.current);
      peakingRef.current = closeMask(peakingRef.current);
      setState(EMPTY);
      return undefined;
    }

    const key = `${url}|${tier ?? ""}|${sampleLongEdge}`;
    const cached = cacheRef.current.get(key);

    // Only the histogram is needed and it is already known: no worker trip.
    if (!wantClipping && !wantPeaking && cached) {
      maskRef.current = closeMask(maskRef.current);
      peakingRef.current = closeMask(peakingRef.current);
      setState({ histogram: cached, mask: null, peaking: null, analysing: false, error: null });
      return undefined;
    }

    if (!worker) return undefined;

    // A mask that belongs to another photo (or a switched off overlay) must go.
    if (!wantClipping) maskRef.current = closeMask(maskRef.current);
    if (!wantPeaking) peakingRef.current = closeMask(peakingRef.current);
    if (maskRef.current && maskRef.current.source !== url) maskRef.current = closeMask(maskRef.current);
    if (peakingRef.current && peakingRef.current.source !== url) {
      peakingRef.current = closeMask(peakingRef.current);
    }

    const id = ++requestIdRef.current;

    setState((current) => ({
      histogram: cached ?? current.histogram,
      mask: maskRef.current,
      peaking: peakingRef.current,
      analysing: true,
      error: null,
    }));

    // Colour / sensitivity tweaks must land immediately; a new photo debounces.
    const immediate = lastUrlRef.current === url;
    lastUrlRef.current = url;

    const request: AnalysisRequest = {
      kind: "analyse",
      id,
      key,
      url,
      sampleLongEdge,
      needClipping: wantClipping,
      clippingLongEdge: wantClipping ? clippingLongEdge : 0,
      needPeaking: wantPeaking,
      peakingLongEdge: wantPeaking ? peakingLongEdge : 0,
      peakingColor,
      peakingSensitivity,
    };

    const timer = window.setTimeout(
      () => worker.postMessage(request),
      immediate || delay <= 0 ? 0 : delay,
    );

    return () => window.clearTimeout(timer);
  }, [
    clippingLongEdge,
    delay,
    enabled,
    peakingColor,
    peakingLongEdge,
    peakingSensitivity,
    sampleLongEdge,
    tier,
    url,
    wantClipping,
    wantPeaking,
  ]);

  return state;
}

