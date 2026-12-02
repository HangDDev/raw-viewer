/**
 * Pure helpers for the histogram and the clipping mask.
 *
 * They live apart from the worker so they can be unit tested with `node:test`
 * (no DOM required).
 */

export const BIN_COUNT = 256;

/** A pixel counts as blown out when every channel is at or above this value. */
export const CLIP_HIGH = 253;
/** A pixel counts as crushed when every channel is at or below this value. */
export const CLIP_LOW = 2;

export interface HistogramData {
  red: Uint32Array;
  green: Uint32Array;
  blue: Uint32Array;
  luma: Uint32Array;
  /** Number of analysed pixels. */
  total: number;
  /** Pixels with every channel >= CLIP_HIGH. */
  clippedHigh: number;
  /** Pixels with every channel <= CLIP_LOW. */
  clippedLow: number;
}

/** RGBA painted over blown out pixels. */
export const MASK_HIGHLIGHT: readonly [number, number, number, number] = [255, 42, 42, 255];
/** RGBA painted over crushed pixels. */
export const MASK_SHADOW: readonly [number, number, number, number] = [40, 128, 255, 255];

export function createHistogram(): HistogramData {
  return {
    red: new Uint32Array(BIN_COUNT),
    green: new Uint32Array(BIN_COUNT),
    blue: new Uint32Array(BIN_COUNT),
    luma: new Uint32Array(BIN_COUNT),
    total: 0,
    clippedHigh: 0,
    clippedLow: 0,
  };
}

/** Rec. 709 luma, rounded into 0..255. */
export function luma(red: number, green: number, blue: number): number {
  const value = Math.round(0.2126 * red + 0.7152 * green + 0.0722 * blue);
  return value < 0 ? 0 : value > 255 ? 255 : value;
}

export function isHighlightClipped(red: number, green: number, blue: number): boolean {
  return red >= CLIP_HIGH && green >= CLIP_HIGH && blue >= CLIP_HIGH;
}

export function isShadowClipped(red: number, green: number, blue: number): boolean {
  return red <= CLIP_LOW && green <= CLIP_LOW && blue <= CLIP_LOW;
}

/** Bins every RGBA pixel into the four histograms (mutates `histogram`). */
export function analysePixels(
  pixels: Uint8ClampedArray | Uint8Array,
  histogram: HistogramData = createHistogram(),
): HistogramData {
  for (let index = 0; index + 3 < pixels.length; index += 4) {
    const red = pixels[index];
    const green = pixels[index + 1];
    const blue = pixels[index + 2];

    histogram.red[red] += 1;
    histogram.green[green] += 1;
    histogram.blue[blue] += 1;
    histogram.luma[luma(red, green, blue)] += 1;
    histogram.total += 1;

    if (isHighlightClipped(red, green, blue)) {
      histogram.clippedHigh += 1;
    } else if (isShadowClipped(red, green, blue)) {
      histogram.clippedLow += 1;
    }
  }

  return histogram;
}

/** Builds an RGBA overlay: transparent, except for the clipped pixels. */
export function buildMask(pixels: Uint8ClampedArray | Uint8Array): Uint8ClampedArray {
  const mask = new Uint8ClampedArray(pixels.length);

  for (let index = 0; index + 3 < pixels.length; index += 4) {
    const red = pixels[index];
    const green = pixels[index + 1];
    const blue = pixels[index + 2];

    let colour: readonly [number, number, number, number] | null = null;
    if (isHighlightClipped(red, green, blue)) colour = MASK_HIGHLIGHT;
    else if (isShadowClipped(red, green, blue)) colour = MASK_SHADOW;

    if (!colour) continue;

    mask[index] = colour[0];
    mask[index + 1] = colour[1];
    mask[index + 2] = colour[2];
    mask[index + 3] = colour[3];
  }

  return mask;
}

/** Fits `width x height` inside `maxLongEdge`, never upscaling. */
export function fitWithin(width: number, height: number, maxLongEdge: number): { width: number; height: number } {
  const longEdge = Math.max(width, height);
  if (longEdge <= 0 || maxLongEdge <= 0) return { width: 0, height: 0 };

  const scale = Math.min(1, maxLongEdge / longEdge);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** Percentage of analysed pixels, rounded to two decimals. */
export function percentage(count: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((count / total) * 10_000) / 100;
}
