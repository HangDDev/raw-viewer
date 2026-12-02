/**
 * Messages exchanged with `analysisWorker.ts`.
 *
 * Kept DOM-free (except the transferable `ImageBitmap`) so both sides can share
 * the exact same types.
 */

export interface AnalysisRequest {
  /** Monotonic id; stale replies are dropped by the hook. */
  id: number;
  /** Echoed back so the hook can key its histogram cache. */
  key: string;
  /** Image URL to analyse (blob: for the fast tier, preview:// for the full one). */
  url: string;
  /** Long edge of the sampling pass used for the histogram. */
  sampleLongEdge: number;
  /** Long edge of the clipping mask (0 = do not build a mask). */
  maskLongEdge: number;
}

export interface AnalysisBins {
  red: Uint32Array;
  green: Uint32Array;
  blue: Uint32Array;
  luma: Uint32Array;
  total: number;
  clippedHigh: number;
  clippedLow: number;
}

export interface AnalysisResponse {
  id: number;
  key: string;
  /** Echoed source URL, so the hook can match a mask to the displayed image. */
  url: string;
  bins?: AnalysisBins;
  /** Present only when a mask was requested. */
  mask?: ImageBitmap;
  maskWidth: number;
  maskHeight: number;
  error?: string;
}
