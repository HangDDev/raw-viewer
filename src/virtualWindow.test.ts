import assert from "node:assert/strict";
import test from "node:test";

import { computeWindow, scrollLeftForCentered, windowSize } from "./virtualWindow.ts";

const ITEM = 102;

test("the first screen mounts only the viewport plus overscan", () => {
  const viewport = computeWindow({ scrollLeft: 0, viewportWidth: 816, itemWidth: ITEM, count: 2000 });

  assert.equal(viewport.start, 0);
  assert.equal(viewport.end, 12, "8 visible + 1 partial + 4 overscan");
  assert.ok(windowSize(viewport) <= 25);
});

test("a mid list scroll stays bounded", () => {
  const viewport = computeWindow({ scrollLeft: ITEM * 500, viewportWidth: 816, itemWidth: ITEM, count: 2000 });

  assert.equal(viewport.start, 496, "500 - 4 overscan");
  assert.ok(windowSize(viewport) <= 25, `mounted ${windowSize(viewport)} items`);
  assert.ok(viewport.start <= 500 && viewport.end >= 500);
});

test("the window never runs past the end of the list", () => {
  const viewport = computeWindow({ scrollLeft: ITEM * 1995, viewportWidth: 816, itemWidth: ITEM, count: 2000 });

  assert.equal(viewport.end, 1999);
  assert.ok(viewport.start <= 1999);
});

test("empty or unmeasured containers render nothing", () => {
  assert.deepEqual(computeWindow({ scrollLeft: 0, viewportWidth: 0, itemWidth: ITEM, count: 10 }), { start: 0, end: -1 });
  assert.deepEqual(computeWindow({ scrollLeft: 0, viewportWidth: 816, itemWidth: ITEM, count: 0 }), { start: 0, end: -1 });
});

test("centring a photo keeps it inside the scroll range", () => {
  const viewportWidth = 816;

  assert.equal(scrollLeftForCentered(0, viewportWidth, ITEM, 2000), 0, "first photo cannot scroll left");
  assert.equal(scrollLeftForCentered(1999, viewportWidth, ITEM, 2000), 2000 * ITEM - viewportWidth, "last photo clamps to the end");

  const middle = scrollLeftForCentered(1000, viewportWidth, ITEM, 2000);
  assert.ok(Math.abs(middle - (1000 * ITEM + ITEM / 2 - viewportWidth / 2)) < 0.001);
});

test("a list shorter than the viewport never scrolls", () => {
  assert.equal(scrollLeftForCentered(2, 816, ITEM, 3), 0);
});
