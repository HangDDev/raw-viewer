/**
 * Off-screen pixel analysis: histogram bins plus an optional clipping mask.
 *
 * Everything runs in this worker so the main thread never touches `ImageData`:
 * the page only receives four 256-entry counters and a transferable bitmap.
 */

import { analysePixels, buildMask, createHistogram, fitWithin } from "./analysisMath";
import type { AnalysisRequest, AnalysisResponse } from "./analysisProtocol";

type WorkerScope = {
  onmessage: ((event: MessageEvent<AnalysisRequest>) => void) | null;
  postMessage: (message: AnalysisResponse, transfer?: Transferable[]) => void;
};

const scope = self as unknown as WorkerScope;

scope.onmessage = (event) => {
  void analyse(event.data);
};

async function analyse(request: AnalysisRequest): Promise<void> {
  try {
    const response = await fetch(request.url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);

    const bitmap = await createImageBitmap(await response.blob());

    try {
      const sample = fitWithin(bitmap.width, bitmap.height, request.sampleLongEdge);
      if (sample.width === 0 || sample.height === 0) throw new Error("影像尺寸無效");

      const bins = analyseBitmap(bitmap, sample.width, sample.height);

      let mask: ImageBitmap | undefined;
      let maskWidth = 0;
      let maskHeight = 0;

      if (request.maskLongEdge > 0) {
        const target = fitWithin(bitmap.width, bitmap.height, request.maskLongEdge);
        if (target.width > 0 && target.height > 0) {
          mask = renderMask(bitmap, target.width, target.height);
          maskWidth = target.width;
          maskHeight = target.height;
        }
      }

      const message: AnalysisResponse = {
        id: request.id,
        key: request.key,
        url: request.url,
        maskWidth,
        maskHeight,
        bins: {
          red: bins.red,
          green: bins.green,
          blue: bins.blue,
          luma: bins.luma,
          total: bins.total,
          clippedHigh: bins.clippedHigh,
          clippedLow: bins.clippedLow,
        },
        mask,
      };

      const transfer: Transferable[] = [
        bins.red.buffer,
        bins.green.buffer,
        bins.blue.buffer,
        bins.luma.buffer,
      ];
      if (mask) transfer.push(mask);

      scope.postMessage(message, transfer);
    } finally {
      bitmap.close();
    }
  } catch (cause) {
    scope.postMessage({
      id: request.id,
      key: request.key,
      url: request.url,
      maskWidth: 0,
      maskHeight: 0,
      error: cause instanceof Error ? cause.message : String(cause),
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

function renderMask(bitmap: ImageBitmap, width: number, height: number): ImageBitmap {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("OffscreenCanvas 2D 不可用");

  context.drawImage(bitmap, 0, 0, width, height);
  const image = context.getImageData(0, 0, width, height);
  const mask = buildMask(image.data);

  const overlay = new ImageData(width, height);
  overlay.data.set(mask);
  context.putImageData(overlay, 0, 0);

  return canvas.transferToImageBitmap();
}
