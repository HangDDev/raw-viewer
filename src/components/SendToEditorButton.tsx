import { useCallback, useEffect, useRef, useState } from "react";

import "./SendToEditorButton.css";

import {
  SELECTED_FOLDER,
  SYSTEM_CHOICE,
  detectedChoice,
  isLightroomTarget,
  sendButtonLabel,
} from "../editorChoice";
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

const MENU_ITEMS = 'button[role^="menuitem"]:not(:disabled)';

/**
 * Split button in the toolbar: the main half explicitly states how many photos
 * will be handed to which editor; the caret opens scope and target selection.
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
  const menuRef = useRef<HTMLDivElement>(null);
  const caretRef = useRef<HTMLButtonElement>(null);

  const close = useCallback((restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) caretRef.current?.focus();
  }, []);

  // Outside click closes; capture-phase Escape closes cleanly without leaking
  // to App's global Escape handler (which would exit Compare or clear filters).
  useEffect(() => {
    if (!open) return undefined;

    const firstItem = menuRef.current?.querySelector<HTMLButtonElement>(MENU_ITEMS);
    firstItem?.focus();

    const handlePointerDown = (event: PointerEvent) => {
      const root = rootRef.current;
      if (root && !root.contains(event.target as Node)) close(false);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close(true);
        return;
      }

      const menu = menuRef.current;
      if (!menu) return;
      const items = [...menu.querySelectorAll<HTMLButtonElement>(MENU_ITEMS)];
      if (items.length === 0) return;

      const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
      if (event.key === "ArrowDown") {
        event.preventDefault();
        items[(currentIndex + 1 + items.length) % items.length].focus();
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        items[(currentIndex - 1 + items.length) % items.length].focus();
      } else if (event.key === "Home") {
        event.preventDefault();
        items[0].focus();
      } else if (event.key === "End") {
        event.preventDefault();
        items[items.length - 1].focus();
      }
    };

    document.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown, true);

    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [close, open]);

  const lightroom = isLightroomTarget(choice);
  const mainDisabled = disabled || busy || (scope === "filtered" && filtered === 0);
  const mainLabel = sendButtonLabel({ scope, total, filtered, choice, busy, disabled: mainDisabled });
  const scopeLabel =
    scope === "filtered"
      ? `目前篩選結果（${filtered} 張）`
      : scope === "all"
        ? `全部未隔離照片（${total} 張）`
        : "目前照片";
  const stageHint = lightroom ? `（會先暫存至 ${SELECTED_FOLDER} 供匯入）` : "";
  const title = `${scopeLabel} → ${choice.name}${stageHint}；送出前會先寫入星等與色標`;

  return (
    <div className="send-split" ref={rootRef}>
      <button
        type="button"
        className="send-split__main"
        disabled={mainDisabled}
        onClick={onSend}
        title={title}
      >
        {mainLabel}
      </button>
      <button
        type="button"
        className="send-split__caret"
        ref={caretRef}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="送修選項"
        title="送修選項：範圍、目標程式與還原暫存"
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next) onOpenMenu();
        }}
      >
        ▾
      </button>

      {open ? (
        <div className="send-menu" ref={menuRef} role="menu" aria-label="送修選項">
          <p className="send-menu__label">送修範圍</p>
          <button
            type="button"
            role="menuitemradio"
            aria-checked={scope === "filtered"}
            className={`send-menu__item${scope === "filtered" ? " is-active" : ""}`}
            onClick={() => {
              onScope("filtered");
              close(true);
            }}
          >
            目前篩選結果
            <span className="send-menu__count">{filtered} 張</span>
          </button>
          <button
            type="button"
            role="menuitemradio"
            aria-checked={scope === "all"}
            className={`send-menu__item${scope === "all" ? " is-active" : ""}`}
            onClick={() => {
              onScope("all");
              close(true);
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
              close(true);
            }}
          >
            目前照片
          </button>
          {scope === "all" && filtered !== total ? (
            <p className="send-menu__hint">
              目前篩選顯示 {filtered} 張；若只要送修篩選結果，請改選「目前篩選結果」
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
                  close(true);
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
              close(true);
            }}
          >
            系統預設程式
          </button>

          {lightroom ? (
            <p className="send-menu__hint">
              Lightroom 僅匯入資料夾：送修時會將照片暫移至 {SELECTED_FOLDER}，隨時可一鍵還原。
            </p>
          ) : null}

          <div className="send-menu__sep" />

          <button
            type="button"
            role="menuitem"
            className="send-menu__item"
            onClick={() => {
              onPickCustom();
              close(false);
            }}
          >
            選擇其他程式 (.exe)…
          </button>
          {choice.kind === "custom" ? <p className="send-menu__hint">目前：{choice.name}</p> : null}

          <div className="send-menu__sep" />

          <button
            type="button"
            role="menuitem"
            className="send-menu__item"
            disabled={staged === 0}
            title={
              staged === 0
                ? `目前 ${SELECTED_FOLDER} 裡沒有照片`
                : `把 ${SELECTED_FOLDER} 裡的 ${staged} 張照片搬回原資料夾`
            }
            onClick={() => {
              onRestore();
              close(true);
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
