/**
 * Off-screen pixel analysis: histogram bins plus an optional clipping mask.
 *
 * Everything runs in this worker so the main thread never touches `ImageData`:
 * the page only receives four 256-entry counters and a transferable bitmap.
 */

import {
  PEAKING_THRESHOLDS,
  analysePixels,
  buildMask,
  computeFocusPeaking,
  createHistogram,
  fitWithin,
  type PixelFrame,
} from "./analysisMath";
import type { AnalysisRequest, WorkerRequest, WorkerResponse } from "./analysisProtocol";

type WorkerScope = {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage: (message: WorkerResponse, transfer?: Transferable[]) => void;
};

const scope = self as unknown as WorkerScope;

/** Keep the last two decoded images so parameter tweaks stay instant. */
const BITMAP_CACHE_LIMIT = 2;
const bitmaps = new Map<string, ImageBitmap>();
/** Requests waiting for a main-thread fallback bitmap, keyed by request id. */
const waiting = new Map<number, AnalysisRequest>();

scope.onmessage = (event) => {
  void handle(event.data);
};

async function handle(message: WorkerRequest): Promise<void> {
  if (message.kind === "fallback") {
    const request = waiting.get(message.id);
    waiting.delete(message.id);

    if (!request) {
      // The request is gone (user moved on): release the transferred bitmap.
      message.bitmap.close();
      return;
    }

    cacheBitmap(message.key, message.bitmap);
    await analyseWithBitmap(request, message.bitmap);
    return;
  }

  // A newer request invalidates any pending fallback of a previous one.
  for (const id of waiting.keys()) waiting.delete(id);

  const cached = reuseBitmap(message.key);
  if (cached) {
    await analyseWithBitmap(message, cached);
    return;
  }

  let bitmap: ImageBitmap;
  try {
    const response = await fetch(message.url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    bitmap = await createImageBitmap(await response.blob());
  } catch (cause) {
    // Some WebView2 builds refuse `fetch()` on custom schemes even though the
    // <img> renders fine, so ask the main thread for pixels instead of failing.
    waiting.set(message.id, message);
    scope.postMessage({
      kind: "needBytes",
      id: message.id,
      key: message.key,
      url: message.url,
      reason: describe(cause),
    });
    return;
  }

  cacheBitmap(message.key, bitmap);
  await analyseWithBitmap(message, bitmap);
}

async function analyseWithBitmap(request: AnalysisRequest, bitmap: ImageBitmap): Promise<void> {
  try {
    const sample = fitWithin(bitmap.width, bitmap.height, request.sampleLongEdge);
    if (sample.width === 0 || sample.height === 0) throw new Error("影像尺寸無效");

    const bins = analyseBitmap(bitmap, sample.width, sample.height);

    let mask: ImageBitmap | undefined;
    let maskWidth = 0;
    let maskHeight = 0;
    if (request.needClipping) {
      const target = fitWithin(bitmap.width, bitmap.height, request.clippingLongEdge);
      if (target.width > 0 && target.height > 0) {
        mask = renderClipping(bitmap, target.width, target.height);
        maskWidth = target.width;
        maskHeight = target.height;
      }
    }

    let peaking: ImageBitmap | undefined;
    let peakingWidth = 0;
    let peakingHeight = 0;
    if (request.needPeaking) {
      const target = fitWithin(bitmap.width, bitmap.height, request.peakingLongEdge);
      if (target.width > 0 && target.height > 0) {
        peaking = renderPeaking(
          bitmap,
          target.width,
          target.height,
          PEAKING_THRESHOLDS[request.peakingSensitivity],
          request.peakingColor,
        );
        peakingWidth = target.width;
        peakingHeight = target.height;
      }
    }

    const message: WorkerResponse = {
      kind: "result",
      id: request.id,
      key: request.key,
      url: request.url,
      maskWidth,
      maskHeight,
      peakingWidth,
      peakingHeight,
      bins: {
        red: bins.red,
        green: bins.green,
        blue: bins.blue,
        luma: bins.luma,
        total: bins.total,
        clippedHigh: bins.clippedHigh,
        clippedLow: bins.clippedLow,
        clippedAny: bins.clippedAny,
        clippedRed: bins.clippedRed,
        clippedGreen: bins.clippedGreen,
        clippedBlue: bins.clippedBlue,
      },
      mask,
      peaking,
    };

    const transfer: Transferable[] = [
      bins.red.buffer,
      bins.green.buffer,
      bins.blue.buffer,
      bins.luma.buffer,
    ];
    if (mask) transfer.push(mask);
    if (peaking) transfer.push(peaking);

    scope.postMessage(message, transfer);
  } catch (cause) {
    scope.postMessage({
      kind: "result",
      id: request.id,
      key: request.key,
      url: request.url,
      maskWidth: 0,
      maskHeight: 0,
      peakingWidth: 0,
      peakingHeight: 0,
      error: describe(cause),
    });
  }
}

function analyseBitmap(bitmap: ImageBitmap, width: number, height: number) {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("OffscreenCanvas 2D 不可用");

  context.drawImage(bitmap, 0, 0, width, height);
  return analysePixels(context.getImageData(0, 0, width, height).data, createHistogram());
}

/** Paints the classified clipping mask (pure white, single channel, shadows). */
function renderClipping(bitmap: ImageBitmap, width: number, height: number): ImageBitmap {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("OffscreenCanvas 2D 不可用");

  context.drawImage(bitmap, 0, 0, width, height);
  const image = context.getImageData(0, 0, width, height);
  const mask = buildMask(image.data);

  context.putImageData(toImageData({ data: mask, width, height }), 0, 0);
  return canvas.transferToImageBitmap();
}

/** Paints the Sobel edge outline used by focus peaking. */
function renderPeaking(
  bitmap: ImageBitmap,
  width: number,
  height: number,
  threshold: number,
  color: "red" | "green" | "blue",
): ImageBitmap {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("OffscreenCanvas 2D 不可用");

  context.drawImage(bitmap, 0, 0, width, height);
  const source = context.getImageData(0, 0, width, height);
  const overlay = computeFocusPeaking(source, threshold, color);

  context.putImageData(toImageData(overlay), 0, 0);
  return canvas.transferToImageBitmap();
}

/** Wraps a plain pixel buffer into an `ImageData` (one copy, type safe). */
function toImageData(frame: PixelFrame): ImageData {
  const image = new ImageData(frame.width, frame.height);
  image.data.set(frame.data);
  return image;
}

function cacheBitmap(key: string, bitmap: ImageBitmap): void {
  const existing = bitmaps.get(key);
  if (existing && existing !== bitmap) existing.close();

  bitmaps.delete(key);
  bitmaps.set(key, bitmap);

  while (bitmaps.size > BITMAP_CACHE_LIMIT) {
    const oldest = bitmaps.keys().next();
    if (oldest.done) break;
    bitmaps.get(oldest.value)?.close();
    bitmaps.delete(oldest.value);
  }
}

/** Most recently used entry; the cache keeps ownership (never closed here). */
function reuseBitmap(key: string): ImageBitmap | undefined {
  const hit = bitmaps.get(key);
  if (!hit) return undefined;

  bitmaps.delete(key);
  bitmaps.set(key, hit);
  return hit;
}

function describe(cause: unknown): string {
  if (cause instanceof Error) return cause.message;
  return typeof cause === "string" ? cause : String(cause);
}
