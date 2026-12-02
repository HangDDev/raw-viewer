import { useEffect, useRef, useState } from "react";

import type { HistogramData } from "../analysisMath";
import type { AnalysisRequest, AnalysisResponse } from "../analysisProtocol";

export interface AnalysisMask {
  /** URL of the image this mask was built from. */
  source: string;
  bitmap: ImageBitmap;
  width: number;
  height: number;
}

export interface AnalysisState {
  histogram: HistogramData | null;
  mask: AnalysisMask | null;
  analysing: boolean;
  error: string | null;
}

interface Options {
  /** Displayed image URL (`blob:` for the fast tier, `preview://` for the full one). */
  url: string | null;
  tier: string | null;
  /** H or J is on. When both are off nothing runs at all. */
  enabled: boolean;
  /** J is on: build the clipping mask too. */
  wantMask: boolean;
  sampleLongEdge?: number;
  maskLongEdge?: number;
  /** Wait this long before analysing, so flying through photos costs nothing. */
  delay?: number;
}

const HISTOGRAM_CACHE_LIMIT = 8;
const EMPTY: AnalysisState = { histogram: null, mask: null, analysing: false, error: null };

/**
 * Keeps the histogram (and optionally the clipping mask) of the displayed image.
 *
 * All pixel work happens in `analysisWorker.ts`; the main thread only stores the
 * resulting counters and hands the mask bitmap to a canvas.
 */
export function useImageAnalysis({
  url,
  tier,
  enabled,
  wantMask,
  sampleLongEdge = 1024,
  maskLongEdge = 4096,
  delay = 120,
}: Options): AnalysisState {
  const [state, setState] = useState<AnalysisState>(EMPTY);
  const workerRef = useRef<Worker | null>(null);
  const requestIdRef = useRef(0);
  const cacheRef = useRef(new Map<string, HistogramData>());
  const maskRef = useRef<AnalysisMask | null>(null);

  useEffect(() => {
    const worker = new Worker(new URL("../analysisWorker.ts", import.meta.url), { type: "module" });
    workerRef.current = worker;

    worker.onmessage = (event: MessageEvent<AnalysisResponse>) => {
      const response = event.data;

      if (response.id !== requestIdRef.current) {
        response.mask?.close();
        return;
      }

      if (response.error || !response.bins) {
        response.mask?.close();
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
        ? {
            source: response.url,
            bitmap: response.mask,
            width: response.maskWidth,
            height: response.maskHeight,
          }
        : null;

      setState({ histogram, mask: maskRef.current, analysing: false, error: null });
    };

    worker.onerror = () => {
      setState((current) => ({ ...current, analysing: false, error: "分析 Worker 發生錯誤" }));
    };

    return () => {
      worker.terminate();
      workerRef.current = null;
      maskRef.current?.bitmap.close();
      maskRef.current = null;
    };
  }, []);

  useEffect(() => {
    const worker = workerRef.current;

    // Nothing to analyse: release the mask so no stale overlay lingers.
    if (!enabled || !url) {
      requestIdRef.current += 1;
      maskRef.current?.bitmap.close();
      maskRef.current = null;
      setState(EMPTY);
      return undefined;
    }

    const key = `${url}|${tier ?? ""}|${sampleLongEdge}`;
    const cached = cacheRef.current.get(key);

    if (!wantMask && cached) {
      maskRef.current?.bitmap.close();
      maskRef.current = null;
      setState({ histogram: cached, mask: null, analysing: false, error: null });
      return undefined;
    }

    if (!worker) return undefined;

    const id = ++requestIdRef.current;

    // The previous mask belongs to another image - drop it right away.
    if (maskRef.current && maskRef.current.source !== url) {
      maskRef.current.bitmap.close();
      maskRef.current = null;
    }

    setState((current) => ({
      histogram: cached ?? current.histogram,
      mask: maskRef.current,
      analysing: true,
      error: null,
    }));

    const timer = window.setTimeout(() => {
      const request: AnalysisRequest = {
        id,
        key,
        url,
        sampleLongEdge,
        maskLongEdge: wantMask ? maskLongEdge : 0,
      };
      worker.postMessage(request);
    }, delay);

    return () => window.clearTimeout(timer);
  }, [delay, enabled, maskLongEdge, sampleLongEdge, tier, url, wantMask]);

  return state;
}
