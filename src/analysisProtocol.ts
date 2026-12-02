/**
 * Messages exchanged with `analysisWorker.ts`.
 *
 * Kept DOM-free (except the transferable `ImageBitmap`) so both sides can share
 * the exact same types.
 */

import type { PeakingColor, PeakingSensitivity } from "./analysisMath.ts";

/** Asks the worker to analyse one image. */
export interface AnalysisRequest {
  kind: "analyse";
  /** Monotonic id; stale replies are dropped by the hook. */
  id: number;
  /** Echoed back so the hook can key its histogram/bitmap caches. */
  key: string;
  /** Image URL to analyse (blob: for the fast tier, preview:// for the full one). */
  url: string;
  /** Long edge of the sampling pass used for the histogram. */
  sampleLongEdge: number;
  /** Build the clipping mask (highlights + shadows). */
  needClipping: boolean;
  /** Long edge of the clipping mask; ignored unless `needClipping`. */
  clippingLongEdge: number;
  /** Build the focus peaking overlay. */
  needPeaking: boolean;
  /** Long edge of the peaking overlay; ignored unless `needPeaking`. */
  peakingLongEdge: number;
  peakingColor: PeakingColor;
  peakingSensitivity: PeakingSensitivity;
}

/**
 * Fallback: the worker could not `fetch()` the custom protocol, so the main
 * thread sends the already decoded pixels instead (zero copy transfer).
 */
export interface AnalysisFallbackRequest {
  kind: "fallback";
  /** Same id as the request that asked for the fallback. */
  id: number;
  key: string;
  url: string;
  bitmap: ImageBitmap;
}

export type WorkerRequest = AnalysisRequest | AnalysisFallbackRequest;

export interface AnalysisBins {
  red: Uint32Array;
  green: Uint32Array;
  blue: Uint32Array;
  luma: Uint32Array;
  total: number;
  /** Every channel >= 253 (pure white). */
  clippedHigh: number;
  /** Every channel <= 2 (crushed shadows). */
  clippedLow: number;
  /** At least one channel >= 253. */
  clippedAny: number;
  clippedRed: number;
  clippedGreen: number;
  clippedBlue: number;
}

export interface AnalysisResponse {
  kind: "result";
  id: number;
  key: string;
  /** Echoed source URL, so the hook can match a mask to the displayed image. */
  url: string;
  bins?: AnalysisBins;
  /** Present only when a clipping mask was requested. */
  mask?: ImageBitmap;
  maskWidth: number;
  maskHeight: number;
  /** Present only when peaking was requested. */
  peaking?: ImageBitmap;
  peakingWidth: number;
  peakingHeight: number;
  error?: string;
}

/** The worker cannot read the URL itself and needs the host to supply pixels. */
export interface AnalysisNeedBytes {
  kind: "needBytes";
  id: number;
  key: string;
  url: string;
  reason: string;
}

export type WorkerResponse = AnalysisResponse | AnalysisNeedBytes;

