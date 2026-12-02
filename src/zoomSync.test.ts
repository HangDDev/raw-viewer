import assert from "node:assert/strict";
import test from "node:test";

import { effectiveSize, fitScaleFor, toScreen, toSnapshot } from "./zoomSync.ts";
import type { PaneGeometry, ZoomSnapshot } from "./zoomSync.ts";

const LANDSCAPE: PaneGeometry = {
  referenceWidth: 6000,
  referenceHeight: 4000,
  rotation: 0,
  mirrorX: 1,
  mirrorY: 1,
};

function close(actual: number, expected: number, message?: string): void {
  assert.ok(Math.abs(actual - expected) < 1e-9, message ?? `${actual} != ${expected}`);
}

test("effectiveSize swaps the footprint for 90 degree rotations", () => {
  assert.deepEqual(effectiveSize(LANDSCAPE), { width: 6000, height: 4000 });
  assert.deepEqual(effectiveSize({ ...LANDSCAPE, rotation: 90 }), { width: 4000, height: 6000 });
  assert.deepEqual(effectiveSize({ ...LANDSCAPE, rotation: -90 }), { width: 4000, height: 6000 });
  assert.deepEqual(effectiveSize({ ...LANDSCAPE, rotation: 180 }), { width: 6000, height: 4000 });
});

test("toScreen keeps the image centre centred", () => {
  assert.deepEqual(toScreen({ scale: 2, nx: 0, ny: 0, mode: "free" }, LANDSCAPE), { scale: 2, x: 0, y: 0 });
});

test("toScreen/toSnapshot round trips exactly for the same geometry", () => {
  const geometries: PaneGeometry[] = [
    LANDSCAPE,
    { ...LANDSCAPE, rotation: 90 },
    { ...LANDSCAPE, rotation: -90, mirrorY: -1 },
    { ...LANDSCAPE, rotation: 180, mirrorX: -1 },
  ];

  for (const geometry of geometries) {
    for (const scale of [0.5, 1, 3.75]) {
      const snapshot: ZoomSnapshot = { scale, nx: 0.12, ny: -0.34, mode: "free" };
      const back = toSnapshot(toScreen(snapshot, geometry), geometry, "free");

      close(back.scale, snapshot.scale);
      close(back.nx, snapshot.nx);
      close(back.ny, snapshot.ny);
    }
  }
});

test("identical geometry yields identical screen transforms", () => {
  const snapshot: ZoomSnapshot = { scale: 2.5, nx: -0.2, ny: 0.3, mode: "free" };
  assert.deepEqual(toScreen(snapshot, LANDSCAPE), toScreen(snapshot, { ...LANDSCAPE }));
});

test("a smaller sensor keeps the relative framing but half the offset", () => {
  const snapshot: ZoomSnapshot = { scale: 1, nx: 0.25, ny: -0.1, mode: "free" };
  const big = toScreen(snapshot, LANDSCAPE);
  const small = toScreen(snapshot, { ...LANDSCAPE, referenceWidth: 3000, referenceHeight: 2000 });

  close(small.x, big.x / 2);
  close(small.y, big.y / 2);
  assert.equal(small.scale, big.scale, "scale is absolute sensor magnification");
});

test("degenerate geometry never yields NaN", () => {
  const empty: PaneGeometry = {
    referenceWidth: 0,
    referenceHeight: 0,
    rotation: 0,
    mirrorX: 1,
    mirrorY: 1,
  };

  assert.deepEqual(toScreen({ scale: 1, nx: 0.5, ny: 0.5, mode: "free" }, empty), {
    scale: 1,
    x: 0,
    y: 0,
  });

  const back = toSnapshot({ scale: 0, x: 10, y: -10 }, empty, "free");
  assert.equal(Number.isFinite(back.nx), true);
  assert.equal(back.nx, 0);
  assert.equal(back.scale, 1, "a zero scale falls back to 1");
});

test("fitScaleFor fits the rotated footprint inside the viewport", () => {
  close(fitScaleFor(3000, 1000, LANDSCAPE), 0.25);
  close(fitScaleFor(3000, 1000, { ...LANDSCAPE, rotation: 90 }), 1 / 6);
  assert.equal(fitScaleFor(0, 0, LANDSCAPE), 1);
});
