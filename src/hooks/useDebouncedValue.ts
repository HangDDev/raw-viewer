import { useEffect, useRef, useState } from "react";

/**
 * Trailing debounce with an escape hatch.
 *
 * When `immediate` is true (the target image is already decoded in the warm
 * cache) the value settles on the next tick instead of after `delay`, which
 * gives a 0 ms photo switch for the pre-read neighbours. Otherwise rapid key
 * presses only ever commit the photo the user actually stopped on.
 *
 * `resetToken` forces an immediate settle when the underlying list changes
 * (e.g. a new folder was scanned), so a stale index can never survive it.
 */
export function useDebouncedValue<T>(value: T, delay: number, immediate = false, resetToken?: unknown): T {
  const [settled, setSettled] = useState(value);
  const lastToken = useRef(resetToken);

  useEffect(() => {
    const tokenChanged = resetToken !== lastToken.current;
    lastToken.current = resetToken;

    if (tokenChanged || immediate || delay <= 0) {
      setSettled(value);
      return undefined;
    }

    const timer = window.setTimeout(() => setSettled(value), delay);
    return () => window.clearTimeout(timer);
  }, [delay, immediate, resetToken, value]);

  return settled;
}
