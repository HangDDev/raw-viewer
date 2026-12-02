import { useCallback, useEffect, useRef, useState } from "react";

import "./SendToEditorButton.css";

import { SELECTED_FOLDER, SYSTEM_CHOICE, detectedChoice } from "../editorChoice";
import type { EditorChoice, PhotoEditor, SendScope } from "../types";

interface SendToEditorButtonProps {
  /** Editors found on this machine; empty falls back to the system default. */
  editors: PhotoEditor[];
  choice: EditorChoice;
  scope: SendScope;
  /** Photos a batch send would include right now. */
  total: number;
  /** Photos left after filtering, shown as a hint when it differs. */
  filtered: number;
  /** Photos waiting in `_Selected`; 0 disables the restore entry. */
  staged: number;
  busy: boolean;
  disabled: boolean;
  onSend: () => void;
  onChoose: (choice: EditorChoice) => void;
  onScope: (scope: SendScope) => void;
  onPickCustom: () => void;
  onRestore: () => void;
  /** Called when the menu opens, so the staged count is fresh. */
  onOpenMenu: () => void;
}

/**
 * Split button in the toolbar: the main half sends immediately with the
 * remembered target, the caret opens scope and target selection.
 */
export function SendToEditorButton({
  editors,
  choice,
  scope,
  total,
  filtered,
  staged,
  busy,
  disabled,
  onSend,
  onChoose,
  onScope,
  onPickCustom,
  onRestore,
  onOpenMenu,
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

  const scopeLabel = scope === "all" ? `全部未隔離照片（${total} 張）` : "目前照片";
  const title = `${scopeLabel} → ${choice.name}`;

  return (
    <div
      className="send-split"
      ref={rootRef}
      // Inline fallback: the split button must keep its own stacking context even
      // if a stylesheet ever fails to load.
      style={{ position: "relative", display: "inline-flex" }}
    >
      <button
        type="button"
        className="send-split__main"
        disabled={disabled || busy}
        onClick={onSend}
        title={`${title}：送出前會先寫入星等與色標`}
      >
        {busy ? "送修中…" : "送修"}
      </button>
      <button
        type="button"
        className="send-split__caret"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="送修選項"
        title="送修選項：範圍與目標程式"
        onClick={() => {
          const next = !open;
          setOpen(next);
          // A side effect must not run inside a state updater: refresh outside.
          if (next) onOpenMenu();
        }}
      >
        ▾
      </button>

      {open ? (
        <div
          className="send-menu"
          role="menu"
          aria-label="送修選項"
          // Inline fallback so the panel always floats instead of reflowing the
          // toolbar, whatever the stylesheet does.
          style={{
            position: "absolute",
            top: "calc(100% + 6px)",
            right: 0,
            zIndex: 999,
            minWidth: "240px",
            display: "flex",
            flexDirection: "column",
          }}
        >
          <p className="send-menu__label">送修範圍</p>
          <button
            type="button"
            role="menuitemradio"
            aria-checked={scope === "all"}
            className={`send-menu__item${scope === "all" ? " is-active" : ""}`}
            onClick={() => {
              onScope("all");
              close();
            }}
          >
            全部未隔離照片
            <span className="send-menu__count">{total} 張</span>
          </button>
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
          {scope === "all" && filtered !== total ? (
            <p className="send-menu__hint">
              目前篩選顯示 {filtered} 張，送出仍包含全部 {total} 張
            </p>
          ) : null}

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

          <div className="send-menu__sep" />

          <button
            type="button"
            role="menuitem"
            className="send-menu__item send-menu__item--action"
            disabled={staged === 0}
            title={
              staged === 0
                ? `目前 ${SELECTED_FOLDER} 裡沒有照片`
                : `把 ${SELECTED_FOLDER} 裡的 ${staged} 張照片搬回原資料夾`
            }
            onClick={() => {
              onRestore();
              close();
            }}
          >
            還原 {SELECTED_FOLDER} 照片回原資料夾
            <span className="send-menu__count">{staged > 0 ? `${staged} 張` : "—"}</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
