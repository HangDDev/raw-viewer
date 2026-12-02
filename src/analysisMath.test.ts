import assert from "node:assert/strict";
import test from "node:test";

import {
  CLIP_COLOURS,
  CLIP_HIGH,
  CLIP_LOW,
  MASK_HIGHLIGHT,
  MASK_SHADOW,
  PEAKING_COLOURS,
  PEAKING_THRESHOLDS,
  analysePixels,
  buildMask,
  classifyClipping,
  computeFocusPeaking,
  createHistogram,
  fitWithin,
  isHighlightClipped,
  isPeakingColor,
  isPeakingSensitivity,
  isShadowClipped,
  luma,
  percentage,
} from "./analysisMath.ts";

function pixels(...values: number[]): Uint8ClampedArray {
  return new Uint8ClampedArray(values);
}

test("fitWithin never upscales and keeps the long edge", () => {
  assert.deepEqual(fitWithin(6000, 4000, 1024), { width: 1024, height: 683 });
  assert.deepEqual(fitWithin(800, 600, 4096), { width: 800, height: 600 });
  assert.deepEqual(fitWithin(4000, 6000, 1024), { width: 683, height: 1024 });
  assert.deepEqual(fitWithin(0, 0, 1024), { width: 0, height: 0 });
});

test("luma uses Rec. 709 weights", () => {
  assert.equal(luma(255, 255, 255), 255);
  assert.equal(luma(0, 0, 0), 0);
  assert.equal(luma(255, 0, 0), 54);
  assert.equal(luma(0, 255, 0), 182);
  assert.equal(luma(0, 0, 255), 18);
});

test("clipping thresholds are inclusive on both ends", () => {
  assert.equal(isHighlightClipped(CLIP_HIGH, CLIP_HIGH, CLIP_HIGH), true);
  assert.equal(isHighlightClipped(CLIP_HIGH - 1, 255, 255), false, "one channel below 253 is not clipped");
  assert.equal(isShadowClipped(CLIP_LOW, CLIP_LOW, CLIP_LOW), true);
  assert.equal(isShadowClipped(CLIP_LOW + 1, 0, 0), false, "one channel above 2 is not clipped");
});

test("analysePixels bins colours, luma and clipping", () => {
  const histogram = analysePixels(
    pixels(
      255, 255, 255, 255, // white: highlighted
      0, 0, 0, 255, // black: crushed
      253, 253, 253, 255, // at the highlight threshold
      2, 2, 2, 255, // at the shadow threshold
      128, 128, 128, 255, // mid grey
    ),
  );

  assert.equal(histogram.total, 5);
  assert.equal(histogram.clippedHigh, 2);
  assert.equal(histogram.clippedLow, 2);
  assert.equal(histogram.red[255], 1);
  assert.equal(histogram.red[253], 1);
  assert.equal(histogram.red[128], 1);
  assert.equal(histogram.luma[128], 1, "mid grey lands in the middle bin");
  assert.equal(histogram.luma.length, 256);
});

test("analysePixels accumulates into an existing histogram", () => {
  const histogram = createHistogram();
  analysePixels(pixels(10, 10, 10, 255), histogram);
  analysePixels(pixels(10, 10, 10, 255), histogram);

  assert.equal(histogram.total, 2);
  assert.equal(histogram.red[10], 2);
});

test("buildMask paints only the clipped pixels", () => {
  const mask = buildMask(
    pixels(
      255, 255, 255, 255,
      0, 0, 0, 255,
      100, 120, 140, 255,
    ),
  );

  assert.deepEqual([...mask.slice(0, 4)], [...MASK_HIGHLIGHT]);
  assert.deepEqual([...mask.slice(4, 8)], [...MASK_SHADOW]);
  assert.deepEqual([...mask.slice(8, 12)], [0, 0, 0, 0], "normal pixels stay transparent");
});

test("percentage formats a two decimal share", () => {
  assert.equal(percentage(1, 4), 25);
  assert.equal(percentage(1, 3), 33.33);
  assert.equal(percentage(0, 0), 0);
});

/** Builds a width x height RGBA frame from a per pixel callback. */
function frame(width: number, height: number, paint: (x: number, y: number) => [number, number, number]) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [red, green, blue] = paint(x, y);
      const at = (y * width + x) * 4;
      data[at] = red;
      data[at + 1] = green;
      data[at + 2] = blue;
      data[at + 3] = 255;
    }
  }
  return { data, width, height };
}

/** Black left half, white right half: a clean vertical edge between x=1 and x=2. */
function verticalEdge(): ReturnType<typeof frame> {
  return frame(5, 5, (x) => (x < 2 ? [0, 0, 0] : [255, 255, 255]));
}

test("peaking sensitivity maps to the documented thresholds", () => {
  assert.deepEqual(PEAKING_THRESHOLDS, { high: 45, medium: 80, low: 130 });
  assert.equal(isPeakingColor("red"), true);
  assert.equal(isPeakingColor("green"), true);
  assert.equal(isPeakingColor("blue"), true);
  assert.equal(isPeakingColor("purple"), false);
  assert.equal(isPeakingColor(undefined), false);
  assert.equal(isPeakingSensitivity("low"), true);
  assert.equal(isPeakingSensitivity("high"), true);
  assert.equal(isPeakingSensitivity("ultra"), false);
});

test("computeFocusPeaking leaves a flat frame fully transparent", () => {
  const flat = frame(6, 6, () => [128, 128, 128]);
  const result = computeFocusPeaking(flat, PEAKING_THRESHOLDS.medium);

  assert.equal(result.width, 6);
  assert.equal(result.height, 6);
  assert.equal(result.data.length, flat.data.length);
  assert.equal(
    result.data.every((value) => value === 0),
    true,
    "a flat area has no edges and must stay transparent",
  );
});

test("computeFocusPeaking lights the edge and keeps the 1px border clear", () => {
  const result = computeFocusPeaking(verticalEdge(), PEAKING_THRESHOLDS.medium, "red");
  const alphaAt = (x: number, y: number) => result.data[(y * 5 + x) * 4 + 3];

  assert.equal(alphaAt(1, 1), 235, "left side of the edge is detected");
  assert.equal(alphaAt(2, 1), 235, "right side of the edge is detected");
  assert.equal(alphaAt(3, 1), 0, "flat white area stays transparent");
  assert.equal(alphaAt(0, 1), 0, "border column stays transparent");
  assert.equal(alphaAt(4, 1), 0, "border column stays transparent");
  assert.equal(alphaAt(1, 0), 0, "border row stays transparent");
  assert.equal(alphaAt(1, 4), 0, "border row stays transparent");
});

test("computeFocusPeaking writes the requested colour", () => {
  for (const color of ["red", "green", "blue"] as const) {
    const result = computeFocusPeaking(verticalEdge(), PEAKING_THRESHOLDS.medium, color);
    const at = (1 * 5 + 1) * 4;
    assert.deepEqual([...result.data.slice(at, at + 4)], [...PEAKING_COLOURS[color]]);
  }
});

test("computeFocusPeaking respects the threshold strictly", () => {
  // |Gx| + |Gy| is exactly 1020 for this edge, so this threshold rejects it.
  const result = computeFocusPeaking(verticalEdge(), 1020, "red");
  assert.equal(
    result.data.every((value) => value === 0),
    true,
  );
});

test("computeFocusPeaking handles frames smaller than the kernel", () => {
  const tiny = frame(2, 2, () => [0, 0, 0]);
  const result = computeFocusPeaking(tiny, 0, "green");

  assert.deepEqual({ width: result.width, height: result.height }, { width: 2, height: 2 });
  assert.equal(result.data.length, tiny.data.length);
  assert.equal(
    result.data.every((value) => value === 0),
    true,
  );
});

test("classifyClipping separates white, channel mixes and shadows", () => {
  assert.equal(classifyClipping(255, 255, 255), "white");
  assert.equal(classifyClipping(253, 253, 253), "white");
  assert.equal(classifyClipping(255, 255, 0), "yellow");
  assert.equal(classifyClipping(255, 0, 255), "magenta");
  assert.equal(classifyClipping(0, 255, 255), "cyan");
  assert.equal(classifyClipping(255, 0, 0), "red");
  assert.equal(classifyClipping(0, 255, 0), "green");
  assert.equal(classifyClipping(0, 0, 255), "blue");
  assert.equal(classifyClipping(253, 252, 252), "red", "a single blown channel is its own warning");
  assert.equal(classifyClipping(2, 2, 2), "shadow");
  assert.equal(classifyClipping(0, 0, 0), "shadow");
  assert.equal(classifyClipping(128, 120, 140), "none");
});

test("buildMask paints pure white and single channel clipping differently", () => {
  const mask = buildMask(
    pixels(
      255, 0, 0, 255, // red channel only
      255, 255, 255, 255, // pure white
      0, 0, 0, 255, // crushed
    ),
  );

  assert.deepEqual([...mask.slice(0, 4)], [...CLIP_COLOURS.red]);
  assert.deepEqual([...mask.slice(4, 8)], [...CLIP_COLOURS.white]);
  assert.deepEqual([...mask.slice(8, 12)], [...CLIP_COLOURS.shadow]);
  assert.notDeepEqual([...CLIP_COLOURS.red], [...CLIP_COLOURS.white], "they must stay distinguishable");
});

test("analysePixels counts single channel highlights separately", () => {
  const histogram = analysePixels(
    pixels(
      255, 0, 0, 255, // red only
      255, 255, 255, 255, // pure white
      0, 0, 0, 255, // crushed
      128, 128, 128, 255, // normal
    ),
  );

  assert.equal(histogram.total, 4);
  assert.equal(histogram.clippedHigh, 1, "only the pure white pixel counts as fully blown");
  assert.equal(histogram.clippedAny, 2, "the single channel highlight counts here");
  assert.equal(histogram.clippedRed, 2);
  assert.equal(histogram.clippedGreen, 1);
  assert.equal(histogram.clippedBlue, 1);
  assert.equal(histogram.clippedLow, 1);
});
