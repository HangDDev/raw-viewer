import { useCallback, useEffect, useState } from "react";

import type { PeakingColor, PeakingSensitivity } from "../analysisMath";
import { DEFAULT_TOGGLES, normalizeToggles, type ToggleState } from "../viewToggleState";

export type { ToggleState } from "../viewToggleState";

export interface ViewToggles extends ToggleState {
  toggleInspector: () => void;
  toggleClipping: () => void;
  toggleFilmstrip: () => void;
  togglePeaking: () => void;
  setPeakingColor: (colour: PeakingColor) => void;
  setPeakingSensitivity: (sensitivity: PeakingSensitivity) => void;
}

const STORAGE_KEY = "raw-viewer.view-toggles";

function readStored(): ToggleState {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_TOGGLES;
    return normalizeToggles(JSON.parse(raw));
  } catch {
    return DEFAULT_TOGGLES;
  }
}

/** H / J / F / P switches and the peaking look, remembered across restarts. */
export function useViewToggles(): ViewToggles {
  const [state, setState] = useState<ToggleState>(readStored);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      /* private mode or a full quota: toggles simply do not persist */
    }
  }, [state]);

  const toggleInspector = useCallback(() => setState((current) => ({ ...current, inspector: !current.inspector })), []);
  const toggleClipping = useCallback(() => setState((current) => ({ ...current, clipping: !current.clipping })), []);
  const toggleFilmstrip = useCallback(() => setState((current) => ({ ...current, filmstrip: !current.filmstrip })), []);
  const togglePeaking = useCallback(() => setState((current) => ({ ...current, peaking: !current.peaking })), []);

  const setPeakingColor = useCallback(
    (peakingColor: PeakingColor) => setState((current) => ({ ...current, peakingColor })),
    [],
  );
  const setPeakingSensitivity = useCallback(
    (peakingSensitivity: PeakingSensitivity) => setState((current) => ({ ...current, peakingSensitivity })),
    [],
  );

  return {
    ...state,
    toggleInspector,
    toggleClipping,
    toggleFilmstrip,
    togglePeaking,
    setPeakingColor,
    setPeakingSensitivity,
  };
}

