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

/** Colour used by the focus peaking overlay. */
export type PeakingColor = "red" | "green" | "blue";
/** How much edge contrast the focus peaking overlay needs to light up. */
export type PeakingSensitivity = "low" | "medium" | "high";

/**
 * Sobel magnitude thresholds (|Gx| + |Gy|, so the range is 0 - 1020).
 * Higher = fewer, stronger edges only.
 */
export const PEAKING_THRESHOLDS: Record<PeakingSensitivity, number> = {
  high: 45,
  medium: 80,
  low: 130,
};

/** RGBA written for every peaking pixel. */
export const PEAKING_COLOURS: Record<PeakingColor, readonly [number, number, number, number]> = {
  red: [255, 45, 45, 235],
  green: [45, 255, 90, 235],
  blue: [60, 165, 255, 235],
};

export function isPeakingColor(value: unknown): value is PeakingColor {
  return value === "red" || value === "green" || value === "blue";
}

export function isPeakingSensitivity(value: unknown): value is PeakingSensitivity {
  return value === "low" || value === "medium" || value === "high";
}

/**
 * Pixel buffer accepted by the analysis helpers.
 *
 * `ImageData` satisfies it structurally, while `node:test` can pass a plain
 * `{ data, width, height }` object because Node has no `ImageData`.
 */
export interface PixelFrame {
  data: Uint8ClampedArray | Uint8Array;
  width: number;
  height: number;
}

export interface HistogramData {
  red: Uint32Array;
  green: Uint32Array;
  blue: Uint32Array;
  luma: Uint32Array;
  /** Number of analysed pixels. */
  total: number;
  /** Pixels with every channel >= CLIP_HIGH (pure white). */
  clippedHigh: number;
  /** Pixels with every channel <= CLIP_LOW. */
  clippedLow: number;
  /** Pixels with at least one channel >= CLIP_HIGH (white or single channel). */
  clippedAny: number;
  clippedRed: number;
  clippedGreen: number;
  clippedBlue: number;
}

/** How a clipped pixel is classified for the mask. */
export type ClipKind =
  | "none"
  | "shadow"
  | "white"
  | "red"
  | "green"
  | "blue"
  | "yellow"
  | "magenta"
  | "cyan";

/**
 * Mask colour per clip kind.
 *
 * Pure white (all three channels blown) gets magenta so it can never be
 * confused with a single channel red highlight or the red peaking overlay.
 */
export const CLIP_COLOURS: Record<Exclude<ClipKind, "none">, readonly [number, number, number, number]> = {
  shadow: [40, 128, 255, 255],
  white: [255, 40, 120, 255],
  red: [255, 90, 40, 255],
  green: [210, 255, 60, 255],
  blue: [60, 165, 255, 255],
  yellow: [255, 220, 60, 255],
  magenta: [255, 60, 220, 255],
  cyan: [60, 230, 255, 255],
};

/** RGBA painted over blown out pixels (pure white clipping). */
export const MASK_HIGHLIGHT = CLIP_COLOURS.white;
/** RGBA painted over crushed pixels. */
export const MASK_SHADOW = CLIP_COLOURS.shadow;

/**
 * Classifies one pixel: pure white first, then the two channel mixes, then the
 * single channels, and only then the crushed shadows.
 */
export function classifyClipping(red: number, green: number, blue: number): ClipKind {
  const redClipped = red >= CLIP_HIGH;
  const greenClipped = green >= CLIP_HIGH;
  const blueClipped = blue >= CLIP_HIGH;

  if (redClipped && greenClipped) return blueClipped ? "white" : "yellow";
  if (redClipped && blueClipped) return "magenta";
  if (greenClipped && blueClipped) return "cyan";
  if (redClipped) return "red";
  if (greenClipped) return "green";
  if (blueClipped) return "blue";

  return isShadowClipped(red, green, blue) ? "shadow" : "none";
}

export function createHistogram(): HistogramData {
  return {
    red: new Uint32Array(BIN_COUNT),
    green: new Uint32Array(BIN_COUNT),
    blue: new Uint32Array(BIN_COUNT),
    luma: new Uint32Array(BIN_COUNT),
    total: 0,
    clippedHigh: 0,
    clippedLow: 0,
    clippedAny: 0,
    clippedRed: 0,
    clippedGreen: 0,
    clippedBlue: 0,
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

    // Per channel first: a single blown channel is a real warning even when the
    // other two still hold detail, so it must not be reported as "fine".
    const redClipped = red >= CLIP_HIGH;
    const greenClipped = green >= CLIP_HIGH;
    const blueClipped = blue >= CLIP_HIGH;

    if (redClipped) histogram.clippedRed += 1;
    if (greenClipped) histogram.clippedGreen += 1;
    if (blueClipped) histogram.clippedBlue += 1;

    if (redClipped || greenClipped || blueClipped) {
      histogram.clippedAny += 1;
      if (redClipped && greenClipped && blueClipped) histogram.clippedHigh += 1;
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

    const kind = classifyClipping(red, green, blue);
    if (kind === "none") continue;

    const colour = CLIP_COLOURS[kind];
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

/**
 * Focus peaking: Sobel edge magnitude over a Rec. 709 luma plane.
 *
 * The 1 px border stays transparent (the 3x3 kernel needs neighbours), and the
 * magnitude is the cheap L1 norm `|Gx| + |Gy|` so the whole pass stays well
 * inside a single Worker frame at 2048 px.
 */
export function computeFocusPeaking(
  frame: PixelFrame,
  threshold: number,
  color: PeakingColor = "red",
): PixelFrame {
  const { data, width, height } = frame;
  // Zero filled = fully transparent.
  const out = new Uint8ClampedArray(data.length);

  if (width < 3 || height < 3) return { data: out, width, height };

  // One luma plane avoids recomputing Rec. 709 eight times per pixel.
  const plane = new Uint8Array(width * height);
  for (let index = 0, pixel = 0; index + 3 < data.length; index += 4, pixel += 1) {
    plane[pixel] = luma(data[index], data[index + 1], data[index + 2]);
  }

  const [red, green, blue, alpha] = PEAKING_COLOURS[color];

  for (let y = 1; y < height - 1; y += 1) {
    const row = y * width;
    const above = row - width;
    const below = row + width;

    for (let x = 1; x < width - 1; x += 1) {
      const topLeft = plane[above + x - 1];
      const topCentre = plane[above + x];
      const topRight = plane[above + x + 1];
      const middleLeft = plane[row + x - 1];
      const middleRight = plane[row + x + 1];
      const bottomLeft = plane[below + x - 1];
      const bottomCentre = plane[below + x];
      const bottomRight = plane[below + x + 1];

      const gradientX = topLeft + 2 * middleLeft + bottomLeft - (topRight + 2 * middleRight + bottomRight);
      const gradientY = topLeft + 2 * topCentre + topRight - (bottomLeft + 2 * bottomCentre + bottomRight);
      const magnitude = (gradientX < 0 ? -gradientX : gradientX) + (gradientY < 0 ? -gradientY : gradientY);

      if (magnitude <= threshold) continue;

      const at = (row + x) * 4;
      out[at] = red;
      out[at + 1] = green;
      out[at + 2] = blue;
      out[at + 3] = alpha;
    }
  }

  return { data: out, width, height };
}
