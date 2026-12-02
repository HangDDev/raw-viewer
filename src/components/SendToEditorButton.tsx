import { useCallback, useEffect, useRef, useState } from "react";

import { SYSTEM_CHOICE, detectedChoice } from "../editorChoice";
import type { EditorChoice, PhotoEditor, SendScope } from "../types";

interface SendToEditorButtonProps {
  /** Editors found on this machine; empty falls back to the system default. */
  editors: PhotoEditor[];
  choice: EditorChoice;
  scope: SendScope;
  /** Photos rated ≥ 4★ in the current list. */
  keepers: number;
  busy: boolean;
  disabled: boolean;
  onSend: () => void;
  onChoose: (choice: EditorChoice) => void;
  onScope: (scope: SendScope) => void;
  onPickCustom: () => void;
}

/**
 * Split button in the toolbar: the main half sends immediately with the
 * remembered target, the caret opens scope and target selection.
 */
export function SendToEditorButton({
  editors,
  choice,
  scope,
  keepers,
  busy,
  disabled,
  onSend,
  onChoose,
  onScope,
  onPickCustom,
}: SendToEditorButtonProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  // Clicking anywhere else - or pressing Escape - closes the menu.
  useEffect(() => {
    if (!open) return undefined;

    const handlePointerDown = (event: PointerEvent) => {
      const root = rootRef.current;
      if (root && !root.contains(event.target as Node)) setOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  const close = useCallback(() => setOpen(false), []);

  const scopeLabel = scope === "keepers" ? `全部精選片（${keepers} 張）` : "目前照片";
  const title = `${scopeLabel} → ${choice.name}`;

  return (
    <div className="send" ref={rootRef}>
      <button
        type="button"
        className="send__main"
        disabled={disabled || busy}
        onClick={onSend}
        title={`${title}：送出前會先寫入星等與色標`}
      >
        {busy ? "送修中…" : "送修"}
      </button>
      <button
        type="button"
        className="send__caret"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="送修選項"
        title="送修選項：範圍與目標程式"
        onClick={() => setOpen((current) => !current)}
      >
        ▾
      </button>

      {open ? (
        <div className="send-menu" role="menu" aria-label="送修選項">
          <p className="send-menu__label">送修範圍</p>
          <button
            type="button"
            role="menuitemradio"
            aria-checked={scope === "current"}
            className={`send-menu__item${scope === "current" ? " is-active" : ""}`}
            onClick={() => {
              onScope("current");
              close();
            }}
          >
            目前照片
          </button>
          <button
            type="button"
            role="menuitemradio"
            aria-checked={scope === "keepers"}
            className={`send-menu__item${scope === "keepers" ? " is-active" : ""}`}
            onClick={() => {
              onScope("keepers");
              close();
            }}
          >
            全部精選片
            <span className="send-menu__count">≥ 4★ · {keepers} 張</span>
          </button>

          <div className="send-menu__sep" />

          <p className="send-menu__label">目標程式</p>
          {editors.length === 0 ? (
            <p className="send-menu__hint">未偵測到已安裝的修圖軟體，將使用系統預設程式。</p>
          ) : null}
          {editors.map((editor) => {
            const active = choice.kind === "detected" && choice.id === editor.id;
            return (
              <button
                key={editor.id}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                className={`send-menu__item${active ? " is-active" : ""}`}
                title={editor.path}
                onClick={() => {
                  onChoose(detectedChoice(editor));
                  close();
                }}
              >
                {editor.name}
              </button>
            );
          })}
          <button
            type="button"
            role="menuitemradio"
            aria-checked={choice.kind === "system"}
            className={`send-menu__item${choice.kind === "system" ? " is-active" : ""}`}
            onClick={() => {
              onChoose(SYSTEM_CHOICE);
              close();
            }}
          >
            系統預設程式
          </button>

          <div className="send-menu__sep" />

          <button
            type="button"
            role="menuitem"
            className="send-menu__item"
            onClick={() => {
              onPickCustom();
              close();
            }}
          >
            選擇其他程式 (.exe)…
          </button>
          {choice.kind === "custom" ? <p className="send-menu__hint">目前：{choice.name}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
