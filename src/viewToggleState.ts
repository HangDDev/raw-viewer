import { isPeakingColor, isPeakingSensitivity, type PeakingColor, type PeakingSensitivity } from "./analysisMath.ts";

/**
 * Persisted state of the view switches.
 *
 * Kept free of React so `normalizeToggles` can be unit tested with `node:test`
 * and reused by anything that needs to read the stored value.
 */
export interface ToggleState {
  /** Right hand inspector sidebar (histogram + shooting parameters). */
  inspector: boolean;
  clipping: boolean;
  filmstrip: boolean;
  /** Focus peaking overlay. */
  peaking: boolean;
  peakingColor: PeakingColor;
  peakingSensitivity: PeakingSensitivity;
}

export const DEFAULT_TOGGLES: ToggleState = {
  inspector: false,
  clipping: false,
  filmstrip: true,
  peaking: false,
  peakingColor: "red",
  peakingSensitivity: "medium",
};

function flag(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/**
 * Normalises whatever was stored under the key.
 *
 * Handles values written by older builds (the inspector flag used to be called
 * `histogram`) and rejects unknown enum values instead of trusting them.
 */
export function normalizeToggles(raw: unknown): ToggleState {
  const source = (typeof raw === "object" && raw !== null ? raw : {}) as Partial<ToggleState> & {
    histogram?: unknown;
  };

  return {
    inspector: flag(source.inspector, flag(source.histogram, DEFAULT_TOGGLES.inspector)),
    clipping: flag(source.clipping, DEFAULT_TOGGLES.clipping),
    filmstrip: flag(source.filmstrip, DEFAULT_TOGGLES.filmstrip),
    peaking: flag(source.peaking, DEFAULT_TOGGLES.peaking),
    peakingColor: isPeakingColor(source.peakingColor) ? source.peakingColor : DEFAULT_TOGGLES.peakingColor,
    peakingSensitivity: isPeakingSensitivity(source.peakingSensitivity)
      ? source.peakingSensitivity
      : DEFAULT_TOGGLES.peakingSensitivity,
  };
}
