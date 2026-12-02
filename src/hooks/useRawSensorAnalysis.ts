import { useCallback, useEffect, useRef, useState } from "react";

import { analyzeRawSensor } from "../api";
import type { RawSensorAnalysis } from "../types";

const CACHE_LIMIT = 4;

function describe(cause: unknown): string {
  if (cause instanceof Error) return cause.message;
  return typeof cause === "string" ? cause : String(cause);
}

/**
 * On-demand sensor analysis of the focused photo.
 *
 * The raw mosaic is decoded only while the panel is switched on, so the normal
 * browsing path stays untouched. Results are cached for the last few photos and
 * the EV trim belongs to the photo, not to the folder.
 */
export function useRawSensorAnalysis(path: string | null) {
  const [enabled, setEnabled] = useState(false);
  const [data, setData] = useState<RawSensorAnalysis | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ev, setEv] = useState(0);

  const cacheRef = useRef(new Map<string, RawSensorAnalysis>());
  const requestRef = useRef(0);

  useEffect(() => {
    requestRef.current += 1;
    const id = requestRef.current;

    if (!enabled || !path) {
      setLoading(false);
      setError(null);
      if (!path) setData(null);
      return;
    }

    const cached = cacheRef.current.get(path);
    if (cached) {
      setData(cached);
      setLoading(false);
      setError(null);
      return;
    }

    // Never show the previous photo's sensor curve while this one decodes.
    setData(null);
    setLoading(true);
    setError(null);

    analyzeRawSensor(path)
      .then((result) => {
        if (id !== requestRef.current) return;

        const cache = cacheRef.current;
        cache.delete(path);
        cache.set(path, result);
        while (cache.size > CACHE_LIMIT) {
          const oldest = cache.keys().next();
          if (oldest.done) break;
          cache.delete(oldest.value);
        }

        setData(result);
        setLoading(false);
      })
      .catch((cause: unknown) => {
        if (id !== requestRef.current) return;
        setError(`無法分析感測器資料：${describe(cause)}`);
        setLoading(false);
      });
  }, [enabled, path]);

  // A new photo starts at 0 EV again.
  useEffect(() => {
    setEv(0);
  }, [path]);

  const toggle = useCallback(() => setEnabled((current) => !current), []);
  const close = useCallback(() => setEnabled(false), []);

  return { enabled, data, loading, error, ev, setEv, toggle, close };
}
