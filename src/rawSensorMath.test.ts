import assert from "node:assert/strict";
import test from "node:test";

import {
  LINEAR_BINS,
  MAX_EV,
  SENSOR_BINS,
  clippedRatio,
  formatEv,
  headroomEv,
  linearQuantile,
  sensorView,
  shiftChannel,
} from "./rawSensorMath.ts";
import type { RawSensorAnalysis } from "./types.ts";

const DISPLAY_FACTOR = LINEAR_BINS / SENSOR_BINS;

function emptyBins(): number[] {
  return new Array<number>(LINEAR_BINS).fill(0);
}

function makeAnalysis(
  red: number[],
  green: number[],
  blue: number[],
  overflow: number[] = [0, 0, 0],
): RawSensorAnalysis {
  return {
    isRaw: true,
    supported: true,
    width: 9504,
    height: 6336,
    sampledPixels: 11_000_000,
    step: 2,
    blackLevels: [512, 512, 512, 512],
    whiteLevels: [16383, 16383, 16383, 16383],
    wbCoeffs: [2, 1, 1.5, 0],
    linearRed: red,
    linearGreen: green,
    linearBlue: blue,
    overflow,
    decodeMs: 900,
  };
}

test("ev 0 keeps every sample and only the white pile clips", () => {
  const bins = emptyBins();
  bins[256] = 10;
  bins[LINEAR_BINS - 1] = 4;

  const channel = shiftChannel(bins, 2, 0);

  assert.equal(channel.total, 14);
  assert.equal(channel.clipped, 2, "the two overflow samples clip at 0 EV");
  assert.equal(channel.bins[256 / DISPLAY_FACTOR], 10, "bin 256 lands in display bin 64");
  assert.equal(channel.bins[SENSOR_BINS - 1], 2, "the last bin keeps its unclipped samples");
});

test("+1 EV doubles the position and clips what leaves the scale", () => {
  const bins = emptyBins();
  bins[256] = 5;
  bins[600] = 7;

  const channel = shiftChannel(bins, 0, 1);

  assert.equal(channel.bins[512 / DISPLAY_FACTOR], 5, "0.25 -> 0.5");
  assert.equal(channel.clipped, 7, "0.586 -> 1.17 is blown");
});

test("-1 EV halves the position", () => {
  const bins = emptyBins();
  bins[512] = 3;

  const channel = shiftChannel(bins, 0, -1);

  assert.equal(channel.bins[256 / DISPLAY_FACTOR], 3, "0.5 -> 0.25");
  assert.equal(channel.clipped, 0);
});

test("clipped samples come back when EV is pulled down", () => {
  const channel = shiftChannel(emptyBins(), 8, -1);

  assert.equal(channel.clipped, 0);
  assert.equal(channel.bins[512 / DISPLAY_FACTOR], 8, "modelled as exactly white");
});

test("shiftChannel never mutates the source bins", () => {
  const bins = emptyBins();
  bins[300] = 4;
  shiftChannel(bins, 0, 2);

  assert.equal(bins[300], 4);
});

test("sensorView scales on the tallest interior bin", () => {
  const red = emptyBins();
  red[100] = 20;
  const green = emptyBins();
  green[200] = 5;

  const view = sensorView(makeAnalysis(red, green, emptyBins()), 0);

  assert.equal(view.peak, 20);
  assert.equal(view.red.bins[100 / DISPLAY_FACTOR], 20);
  assert.equal(view.green.bins[200 / DISPLAY_FACTOR], 5);
});

test("clippedRatio reports the share above white", () => {
  assert.equal(clippedRatio({ bins: new Uint32Array(SENSOR_BINS), clipped: 25, total: 100 }), 0.25);
  assert.equal(clippedRatio({ bins: new Uint32Array(SENSOR_BINS), clipped: 0, total: 0 }), 0);
});

test("linearQuantile mixes the three channels evenly", () => {
  const red = emptyBins();
  red[256] = 10;
  const green = emptyBins();
  green[768] = 10;

  const analysis = makeAnalysis(red, green, emptyBins());

  // Half the weight at 0.25 and half at 0.75: the median sits on 0.75.
  assert.equal(linearQuantile(analysis, 0.5), 0.75);
});

test("headroomEv turns the p99.9 level into stops", () => {
  const bins = emptyBins();
  bins[512] = 1000;

  const analysis = makeAnalysis(bins, bins, bins);

  assert.ok(Math.abs(headroomEv(analysis) - 1) < 0.01, "half scale leaves one stop");
});

test("already clipped files report no headroom", () => {
  const bins = emptyBins();
  bins[LINEAR_BINS - 1] = 1000;

  const analysis = makeAnalysis(bins, bins, bins, [1000, 1000, 1000]);

  assert.equal(headroomEv(analysis), 0);
});

test("headroomEv stays inside the slider range", () => {
  const bins = emptyBins();
  bins[1] = 1000;

  const analysis = makeAnalysis(bins, bins, bins);

  assert.equal(headroomEv(analysis), MAX_EV);
  assert.equal(headroomEv(makeAnalysis(emptyBins(), emptyBins(), emptyBins())), MAX_EV);
});

test("formatEv keeps one decimal and an explicit sign", () => {
  assert.equal(formatEv(0), "0.0 EV");
  assert.equal(formatEv(0.01), "0.0 EV");
  assert.equal(formatEv(1.25), "+1.3 EV");
  assert.equal(formatEv(-2), "-2.0 EV");
  assert.equal(formatEv(MAX_EV), "+4.0 EV");
});
