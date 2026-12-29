import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";

import "./ShortcutModal.css";

import { SHORTCUT_GROUPS } from "../shortcutGroups";

interface ShortcutModalProps {
  open: boolean;
  onClose: () => void;
}

/**
 * `?` cheat sheet.
 *
 * Rendered into `document.body` so the fixed overlay can never be clipped or
 * offset by a transformed / contained ancestor, and so it always sits above the
 * toolbar, filmstrip and toasts.
 */
const FOCUSABLE = 'button:not(:disabled), [href], input:not(:disabled), [tabindex]:not([tabindex="-1"])';

export function ShortcutModal({ open, onClose }: ShortcutModalProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  // Put the keyboard inside the modal, trap Tab cycling, and restore focus on close.
  useEffect(() => {
    if (!open) return undefined;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const card = cardRef.current;
      if (!card) return;
      const nodes = [...card.querySelectorAll<HTMLElement>(FOCUSABLE)];
      if (nodes.length === 0) return;

      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      previous?.focus();
    };
  }, [open]);

  if (!open) return null;

  return createPortal(
    <div
      className="shortcut-modal"
      role="presentation"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="shortcut-modal__card"
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcut-modal-title"
      >
        <div className="shortcut-modal__bar">
          <span className="shortcut-modal__title" id="shortcut-modal-title">
            快捷鍵速查
          </span>
          <span className="shortcut-modal__hint">
            按 <kbd>?</kbd> 或 <kbd>Esc</kbd> 關閉
          </span>
          <button
            type="button"
            className="shortcut-modal__close"
            onClick={onClose}
            title="關閉 (Esc)"
            aria-label="關閉速查表"
            ref={closeRef}
          >
            ×
          </button>
        </div>

        <div className="shortcut-modal__grid">
          {SHORTCUT_GROUPS.map((group) => (
            <section className="shortcut-group" key={group.title}>
              <h3 className="shortcut-group__title">{group.title}</h3>
              <dl className="shortcut-group__list">
                {group.items.map((item) => (
                  <div className="shortcut-row" key={`${group.title}-${item.keys}`}>
                    <dt>
                      <kbd>{item.keys}</kbd>
                    </dt>
                    <dd>{item.label}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}
