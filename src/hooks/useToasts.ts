import { useCallback, useEffect, useRef, useState } from "react";

export type ToastKind = "info" | "error";

export interface ToastMessage {
  id: number;
  text: string;
  kind: ToastKind;
}

/** How long a toast stays on screen. */
const VISIBLE_MS = 2600;
/** Older toasts are dropped so the stack never covers the photo. */
const MAX_VISIBLE = 3;

export function useToasts() {
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const nextId = useRef(1);
  const timers = useRef<number[]>([]);

  const push = useCallback((text: string, kind: ToastKind = "info") => {
    const id = nextId.current++;
    setToasts((current) => [...current, { id, text, kind }].slice(-MAX_VISIBLE));

    const timer = window.setTimeout(() => {
      setToasts((current) => current.filter((toast) => toast.id !== id));
    }, VISIBLE_MS);
    timers.current.push(timer);
  }, []);

  useEffect(
    () => () => {
      for (const timer of timers.current) window.clearTimeout(timer);
      timers.current = [];
    },
    [],
  );

  return { toasts, push };
}
