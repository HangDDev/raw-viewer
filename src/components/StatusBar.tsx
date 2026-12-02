import type { ZoomMode } from "../hooks/useZoomPan";
import type { ImageInfo, PhotoEntry } from "../types";
import { ColorLabelPicker } from "./ColorLabelPicker";
import { RatingStars } from "./RatingStars";
import type { RenderTier } from "./Viewer";

interface StatusBarProps {
  photo: PhotoEntry | null;
  index: number;
  total: number;
  info: ImageInfo | null;
  zoomPercent: number;
  zoomMode: ZoomMode;
  tier: RenderTier;
  onRate: (rating: number) => void;
  onLabel: (label: string | null) => void;
  /** Running app version shown at the far right. */
  appVersion: string;
  /** A manual update check is in flight. */
  checkingUpdate: boolean;
  onCheckUpdate: () => void;
  /** Opens the keyboard cheat sheet (same as pressing `?`). */
  onShowShortcuts: () => void;
}

const ZOOM_LABELS: Record<ZoomMode, string> = {
  fit: "適應螢幕",
  actual: "100%",
  free: "自訂縮放",
};

const TIER_LABELS: Record<RenderTier, string> = {
  fast: "快速預覽",
  full: "原圖",
};

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function StatusBar({
  photo,
  index,
  total,
  info,
  zoomPercent,
  zoomMode,
  tier,
  onRate,
  onLabel,
  appVersion,
  checkingUpdate,
  onCheckUpdate,
  onShowShortcuts,
}: StatusBarProps) {
  const versionButton = (
    <button
      type="button"
      className="status-bar__version"
      onClick={onCheckUpdate}
      disabled={checkingUpdate}
      title="點擊檢查更新"
    >
      {checkingUpdate ? "檢查中…" : `v${appVersion || "—"}`}
    </button>
  );

  const helpButton = (
    <button
      type="button"
      className="status-bar__help"
      onClick={onShowShortcuts}
      title="快捷鍵速查 (?)"
      aria-label="快捷鍵速查"
    >
      ?
    </button>
  );

  if (!photo) {
    return (
      <footer className="status-bar">
        <span className="status-bar__muted">尚未開啟任何照片</span>
        <span className="status-bar__spacer" />
        {helpButton}
        {versionButton}
      </footer>
    );
  }

  return (
    <footer className="status-bar">
      <span className="status-bar__name" title={photo.path}>
        {photo.name}
      </span>
      <span>
        {index + 1} / {total}
      </span>
      <RatingStars rating={photo.rating} onRate={onRate} />
      <ColorLabelPicker label={photo.label} onChange={onLabel} />
      <span>{info ? `${info.width} × ${info.height}` : "—"}</span>
      <span className="status-bar__muted">{info ? `預覽 ${info.previewWidth} × ${info.previewHeight}` : ""}</span>
      <span className={`status-bar__tier status-bar__tier--${tier}`}>{TIER_LABELS[tier]}</span>
      <span className="status-bar__spacer" />
      <span className="status-bar__muted">{formatSize(photo.size)}</span>
      <span className="status-bar__zoom">{zoomPercent}%</span>
      <span className="status-bar__mode">{ZOOM_LABELS[zoomMode]}</span>
      {helpButton}
      {versionButton}
    </footer>
  );
}


