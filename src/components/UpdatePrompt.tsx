import { useEffect, useMemo, useRef } from "react";

import type { AvailableUpdate, UpdatePhase } from "../hooks/useUpdater";
import { parseReleaseNotes, type InlineRun } from "../releaseNotesFormat";

interface UpdatePromptProps {
  update: AvailableUpdate;
  phase: UpdatePhase;
  downloaded: number;
  total: number | null;
  error: string | null;
  onInstall: () => void;
  onDismiss: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(0, Math.round(bytes / 1024))} KB`;
}

function renderRuns(runs: InlineRun[]) {
  return runs.map((run, index) => {
    if (run.kind === "strong") return <strong key={index}>{run.text}</strong>;
    if (run.kind === "code") return <code key={index}>{run.text}</code>;
    return <span key={index}>{run.text}</span>;
  });
}

const FOCUSABLE = 'button:not(:disabled), [href], input:not(:disabled), [tabindex]:not([tabindex="-1"])';

/** Modal card shown when a signed update is available. */
export function UpdatePrompt({
  update,
  phase,
  downloaded,
  total,
  error,
  onInstall,
  onDismiss,
}: UpdatePromptProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const laterRef = useRef<HTMLButtonElement>(null);
  const busy = phase === "downloading" || phase === "installing";
  const percent = total !== null && total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : null;

  const blocks = useMemo(() => (update.notes ? parseReleaseNotes(update.notes) : []), [update.notes]);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    laterRef.current?.focus();
    return () => previous?.focus();
  }, []);

  useEffect(() => {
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
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const progressLabel =
    phase === "installing"
      ? "安裝中，完成後會自動重新啟動…"
      : percent !== null && total !== null
        ? `下載中 ${percent}% · ${formatBytes(downloaded)} / ${formatBytes(total)}`
        : `下載中 · ${formatBytes(downloaded)}`;

  return (
    <div className="update-prompt" role="presentation">
      <div
        className="update-prompt__card"
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="update-prompt-title"
      >
        <div className="update-prompt__header">
          <span className="update-prompt__title" id="update-prompt-title">
            有新版本可用
          </span>
          <span className="update-prompt__version">v{update.version}</span>
        </div>

        <p className="update-prompt__meta">目前版本 v{update.currentVersion} · 更新完成後會自動重新啟動 Raw Viewer</p>

        {blocks.length > 0 ? (
          <div className="update-prompt__notes">
            {blocks.map((block, index) => {
              if (block.kind === "heading") {
                return (
                  <h4 key={index} className="update-prompt__notes-heading">
                    {block.text}
                  </h4>
                );
              }
              if (block.kind === "list") {
                return (
                  <ul key={index} className="update-prompt__notes-list">
                    {block.items.map((item, itemIndex) => (
                      <li key={itemIndex}>{renderRuns(item)}</li>
                    ))}
                  </ul>
                );
              }
              return (
                <p key={index} className="update-prompt__notes-para">
                  {renderRuns(block.runs)}
                </p>
              );
            })}
          </div>
        ) : null}

        {busy ? (
          <div className="update-prompt__progress" aria-live="polite">
            <div className="update-prompt__track">
              <div
                className={`update-prompt__bar${percent === null ? " is-indeterminate" : ""}`}
                style={percent === null ? undefined : { width: `${percent}%` }}
              />
            </div>
            <span className="update-prompt__label">{progressLabel}</span>
          </div>
        ) : null}

        {error ? <p className="update-prompt__error">更新失敗：{error}</p> : null}

        <div className="update-prompt__actions">
          <button type="button" className="button" onClick={onDismiss} disabled={busy} ref={laterRef}>
            稍後再說
          </button>
          <button type="button" className="button button--primary" onClick={onInstall} disabled={busy}>
            {busy ? "更新中…" : "立即更新"}
          </button>
        </div>
      </div>
    </div>
  );
}
