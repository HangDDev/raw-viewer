import { useCallback, useEffect, useRef, useState } from "react";

export type ToastKind = "info" | "error";

export interface ToastMessage {
  id: number;
  text: string;
  kind: ToastKind;
}

/** Default toast duration (errors and high-stakes file moves stay longer). */
const INFO_MS = 2800;
const ERROR_MS = 4800;
/** Older toasts are dropped so the stack never covers the photo. */
const MAX_VISIBLE = 3;

export function useToasts() {
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const nextId = useRef(1);
  const timers = useRef<Set<number>>(new Set());

  const push = useCallback((text: string, kind: ToastKind = "info", durationMs?: number) => {
    const id = nextId.current++;
    setToasts((current) => [...current, { id, text, kind }].slice(-MAX_VISIBLE));

    const delay = durationMs ?? (kind === "error" ? ERROR_MS : INFO_MS);
    const timer = window.setTimeout(() => {
      timers.current.delete(timer);
      setToasts((current) => current.filter((toast) => toast.id !== id));
    }, delay);
    timers.current.add(timer);
  }, []);

  useEffect(
    () => () => {
      for (const timer of timers.current) window.clearTimeout(timer);
      timers.current.clear();
    },
    [],
  );

  return { toasts, push };
}
