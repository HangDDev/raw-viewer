import type { AvailableUpdate, UpdatePhase } from "../hooks/useUpdater";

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
  const busy = phase === "downloading" || phase === "installing";
  const percent = total !== null && total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : null;

  const progressLabel =
    phase === "installing"
      ? "安裝中，完成後會自動重新啟動…"
      : percent !== null && total !== null
        ? `下載中 ${percent}% · ${formatBytes(downloaded)} / ${formatBytes(total)}`
        : `下載中 · ${formatBytes(downloaded)}`;

  return (
    <div className="update-prompt" role="dialog" aria-modal="true" aria-labelledby="update-prompt-title">
      <div className="update-prompt__card">
        <header className="update-prompt__header">
          <span className="update-prompt__title" id="update-prompt-title">
            有新版本可用
          </span>
          <span className="update-prompt__version">v{update.version}</span>
        </header>

        <p className="update-prompt__meta">目前版本 v{update.currentVersion} · 更新完成後會自動重新啟動 Raw Viewer</p>

        {update.notes ? <pre className="update-prompt__notes">{update.notes}</pre> : null}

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

        <footer className="update-prompt__actions">
          <button type="button" className="button" onClick={onDismiss} disabled={busy}>
            稍後再說
          </button>
          <button type="button" className="button button--primary" onClick={onInstall} disabled={busy}>
            {busy ? "更新中…" : "立即更新"}
          </button>
        </footer>
      </div>
    </div>
  );
}
