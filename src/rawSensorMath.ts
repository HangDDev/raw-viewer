/**
 * Frontend math for the true RAW sensor histogram.
 *
 * The backend ships 1024 linear bins per channel plus the number of samples
 * that reached the white level. Everything the exposure slider does - shifting,
 * clipping and the headroom estimate - happens here, so dragging the slider
 * never touches IPC and stays smooth at 60 fps.
 */

import type { RawSensorAnalysis } from "./types";

/** Bins per channel as sent by the backend. */
export const LINEAR_BINS = 1024;
/** Bins used by the sensor histogram canvas. */
export const SENSOR_BINS = 256;
/** EV range of the compensation slider. */
export const MIN_EV = -4;
export const MAX_EV = 4;

/** One channel after the exposure shift. */
export interface ShiftedChannel {
  /** `SENSOR_BINS` counts, ready to draw. */
  bins: Uint32Array;
  /** Samples at or above white after the shift. */
  clipped: number;
  /** Samples of this channel before the shift (constant). */
  total: number;
}

export interface SensorView {
  red: ShiftedChannel;
  green: ShiftedChannel;
  blue: ShiftedChannel;
  /** Tallest bin of any channel, used to scale the canvas. */
  peak: number;
}

function sumOf(bins: readonly number[]): number {
  let total = 0;
  for (let bin = 0; bin < bins.length; bin += 1) total += bins[bin];
  return total;
}

/**
 * Applies `x' = x * 2^EV` to one linear channel.
 *
 * Samples at or above white are indistinguishable inside the file, so they are
 * modelled as exactly white: pulling EV down brings them back into view, but
 * they never regain detail the sensor did not record.
 */
export function shiftChannel(
  bins: readonly number[],
  overflow: number,
  ev: number,
): ShiftedChannel {
  const gain = 2 ** ev;
  const shifted = new Uint32Array(LINEAR_BINS);
  const last = LINEAR_BINS - 1;
  let clipped = 0;

  for (let bin = 0; bin < LINEAR_BINS; bin += 1) {
    // The pile in the last bin also contains the raw overflow; keep it apart so
    // it is not counted twice.
    const count = bin === last ? Math.max(0, bins[bin] - overflow) : bins[bin];
    if (count === 0) continue;

    const position = Math.round(bin * gain);
    if (position >= LINEAR_BINS) {
      clipped += count;
      continue;
    }
    shifted[position] += count;
  }

  const overflowPosition = Math.round(LINEAR_BINS * gain);
  if (overflowPosition >= LINEAR_BINS) clipped += overflow;
  else shifted[overflowPosition] += overflow;

  const factor = LINEAR_BINS / SENSOR_BINS;
  const out = new Uint32Array(SENSOR_BINS);
  for (let bin = 0; bin < LINEAR_BINS; bin += 1) {
    if (shifted[bin] === 0) continue;
    out[Math.min(SENSOR_BINS - 1, Math.floor(bin / factor))] += shifted[bin];
  }

  return { bins: out, clipped, total: sumOf(bins) };
}

/** Shifts all three channels and finds the scaling peak. */
export function sensorView(analysis: RawSensorAnalysis, ev: number): SensorView {
  const red = shiftChannel(analysis.linearRed, analysis.overflow[0] ?? 0, ev);
  const green = shiftChannel(analysis.linearGreen, analysis.overflow[1] ?? 0, ev);
  const blue = shiftChannel(analysis.linearBlue, analysis.overflow[2] ?? 0, ev);

  // The extreme bins are ignored: the clipping spike would flatten the rest.
  let peak = 1;
  for (const channel of [red, green, blue]) {
    for (let bin = 1; bin < SENSOR_BINS - 1; bin += 1) {
      if (channel.bins[bin] > peak) peak = channel.bins[bin];
    }
  }

  return { red, green, blue, peak };
}

/** Share of one channel that sits at or above white, 0 - 1. */
export function clippedRatio(channel: ShiftedChannel): number {
  return channel.total > 0 ? channel.clipped / channel.total : 0;
}

/**
 * Linear value below which `quantile` of all samples sit (0 - 1).
 *
 * Each channel contributes equally, so a red heavy sunset does not drown out
 * the green and blue evidence.
 */
export function linearQuantile(analysis: RawSensorAnalysis, quantile: number): number {
  const channels = [analysis.linearRed, analysis.linearGreen, analysis.linearBlue];
  const totals = channels.map(sumOf);
  const grand = totals[0] + totals[1] + totals[2];
  if (grand === 0) return 0;

  let cumulative = 0;
  for (let bin = 0; bin < LINEAR_BINS; bin += 1) {
    for (let channel = 0; channel < 3; channel += 1) {
      if (totals[channel] === 0) continue;
      cumulative += channels[channel][bin] / totals[channel] / 3;
    }
    if (cumulative >= quantile) {
      // The last bin is the clipped pile: treat it as exactly white.
      return bin === LINEAR_BINS - 1 ? 1 : bin / LINEAR_BINS;
    }
  }

  return 1;
}

/**
 * How many EV can still be added before 0.1% of the pixels reach white.
 *
 * `-log2(p99.9)`: a scene whose brightest 0.1% sits at half scale can take
 * exactly one more stop. Already clipped files report 0 EV.
 */
export function headroomEv(analysis: RawSensorAnalysis): number {
  const quantile = linearQuantile(analysis, 0.999);
  if (quantile <= 0) return MAX_EV;
  const headroom = -Math.log2(quantile);
  return Math.min(MAX_EV, Math.max(0, headroom));
}

/** `+1.5 EV`, `0.0 EV`, `-2.0 EV`. */
export function formatEv(ev: number): string {
  const rounded = Math.abs(ev) < 0.05 ? 0 : ev;
  const sign = rounded > 0 ? "+" : "";
  return `${sign}${rounded.toFixed(1)} EV`;
}
