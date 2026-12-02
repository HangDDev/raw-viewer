import { useEffect, useRef } from "react";

import { SHORTCUT_GROUPS } from "../shortcutGroups";

interface ShortcutModalProps {
  open: boolean;
  onClose: () => void;
}

/**
 * `?` cheat sheet: the same graphite glass card as the update prompt, with the
 * four groups laid out in two columns.
 */
export function ShortcutModal({ open, onClose }: ShortcutModalProps) {
  const closeRef = useRef<HTMLButtonElement>(null);

  // Put the keyboard where the user expects it as soon as the card appears.
  useEffect(() => {
    if (open) closeRef.current?.focus();
  }, [open]);

  if (!open) return null;

  return (
    <div
      className="shortcut-modal"
      role="presentation"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="shortcut-modal__card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcut-modal-title"
      >
        <header className="shortcut-modal__header">
          <span className="shortcut-modal__title" id="shortcut-modal-title">
            快捷鍵速查
          </span>
          <span className="shortcut-modal__hint">
            按 <kbd>?</kbd> 或 <kbd>Esc</kbd> 關閉
          </span>
          <span className="shortcut-modal__spacer" />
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
        </header>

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
    </div>
  );
}
