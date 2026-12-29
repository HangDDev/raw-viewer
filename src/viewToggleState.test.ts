import assert from "node:assert/strict";
import test from "node:test";

import { DEFAULT_TOGGLES, normalizeToggles } from "./viewToggleState.ts";

test("defaults keep the darkroom clean with inspector hidden and peaking off", () => {
  assert.deepEqual(DEFAULT_TOGGLES, {
    inspector: false,
    clipping: false,
    filmstrip: true,
    peaking: false,
    peakingColor: "red",
    peakingSensitivity: "medium",
  });
});

test("normalizeToggles falls back to the defaults", () => {
  assert.deepEqual(normalizeToggles(null), DEFAULT_TOGGLES);
  assert.deepEqual(normalizeToggles(undefined), DEFAULT_TOGGLES);
  assert.deepEqual(normalizeToggles("nonsense"), DEFAULT_TOGGLES);
  assert.deepEqual(normalizeToggles(42), DEFAULT_TOGGLES);
  assert.deepEqual(normalizeToggles({}), DEFAULT_TOGGLES);
});

test("normalizeToggles migrates the legacy histogram flag", () => {
  assert.equal(normalizeToggles({ histogram: false }).inspector, false);
  assert.equal(normalizeToggles({ histogram: true }).inspector, true);
  // A stored `inspector` wins over the legacy key.
  assert.equal(normalizeToggles({ inspector: true, histogram: false }).inspector, true);
});

test("normalizeToggles keeps valid persisted values", () => {
  const stored = {
    inspector: false,
    clipping: true,
    filmstrip: false,
    peaking: true,
    peakingColor: "green",
    peakingSensitivity: "high",
  };

  assert.deepEqual(normalizeToggles(stored), stored);
});

test("normalizeToggles rejects unknown enum values and non booleans", () => {
  const result = normalizeToggles({
    peakingColor: "purple",
    peakingSensitivity: "ultra",
    clipping: "yes",
    peaking: 1,
    filmstrip: null,
  });

  assert.equal(result.peakingColor, "red");
  assert.equal(result.peakingSensitivity, "medium");
  assert.equal(result.clipping, false);
  assert.equal(result.peaking, false);
  assert.equal(result.filmstrip, true);
});

test("normalizeToggles accepts every documented enum member", () => {
  for (const colour of ["red", "green", "blue"] as const) {
    assert.equal(normalizeToggles({ peakingColor: colour }).peakingColor, colour);
  }
  for (const sensitivity of ["low", "medium", "high"] as const) {
    assert.equal(normalizeToggles({ peakingSensitivity: sensitivity }).peakingSensitivity, sensitivity);
  }
});
