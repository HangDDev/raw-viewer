import { useCallback, useEffect, useState } from "react";

export interface ViewToggles {
  /** Right hand inspector sidebar (histogram + shooting parameters). */
  inspector: boolean;
  clipping: boolean;
  filmstrip: boolean;
  toggleInspector: () => void;
  toggleClipping: () => void;
  toggleFilmstrip: () => void;
}

interface ToggleState {
  inspector: boolean;
  clipping: boolean;
  filmstrip: boolean;
}

const STORAGE_KEY = "raw-viewer.view-toggles";

const DEFAULTS: ToggleState = { inspector: true, clipping: false, filmstrip: true };

function readStored(): ToggleState {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULTS;

    const parsed = JSON.parse(raw) as Partial<ToggleState> & { histogram?: boolean };
    return {
      // Older builds stored the histogram flag under `histogram`.
      inspector:
        typeof parsed.inspector === "boolean"
          ? parsed.inspector
          : typeof parsed.histogram === "boolean"
            ? parsed.histogram
            : DEFAULTS.inspector,
      clipping: typeof parsed.clipping === "boolean" ? parsed.clipping : DEFAULTS.clipping,
      filmstrip: typeof parsed.filmstrip === "boolean" ? parsed.filmstrip : DEFAULTS.filmstrip,
    };
  } catch {
    return DEFAULTS;
  }
}

/** H / J / F switches, remembered across restarts. */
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

  return { ...state, toggleInspector, toggleClipping, toggleFilmstrip };
}
