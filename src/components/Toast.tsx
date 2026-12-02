import type { ToastMessage } from "../hooks/useToasts";

interface ToastStackProps {
  toasts: ToastMessage[];
}

/** Transient feedback for ratings, rejects and failures. */
export function ToastStack({ toasts }: ToastStackProps) {
  if (toasts.length === 0) return null;

  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((toast) => (
        <div key={toast.id} className={`toast toast--${toast.kind}`}>
          {toast.text}
        </div>
      ))}
    </div>
  );
}
