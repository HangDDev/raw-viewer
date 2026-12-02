import assert from "node:assert/strict";
import test from "node:test";

import {
  CLIP_HIGH,
  CLIP_LOW,
  MASK_HIGHLIGHT,
  MASK_SHADOW,
  analysePixels,
  buildMask,
  createHistogram,
  fitWithin,
  isHighlightClipped,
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
