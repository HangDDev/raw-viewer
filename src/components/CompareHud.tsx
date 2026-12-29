import type { CompareSide, ImageInfo, PhotoEntry } from "../types";
import { ColorLabelPicker } from "./ColorLabelPicker";
import { RatingStars } from "./RatingStars";

interface CompareHudProps {
  side: CompareSide;
  focused: boolean;
  photo: PhotoEntry;
  info: ImageInfo | null;
  onRate: (rating: number) => void;
  onLabel: (label: string | null) => void;
}

/** `1/250s · f/2.8 · ISO 800 · 35mm`, skipping whatever the EXIF block lacks. */
function formatParams(info: ImageInfo | null): string {
  if (!info) return "—";

  const parts: string[] = [];
  if (info.exposureTime) parts.push(`${info.exposureTime}s`);
  if (info.fNumber) parts.push(`f/${info.fNumber.toFixed(1).replace(/\.0$/, "")}`);
  if (info.iso) parts.push(`ISO ${info.iso}`);
  if (info.focalLength) parts.push(`${Math.round(info.focalLength)}mm`);

  return parts.length > 0 ? parts.join(" · ") : "—";
}

/**
 * Corner overlay of one compare pane: role + file name + shooting parameters on
 * top, clickable rating and colour label at the bottom. The capsules stay
 * translucent and only the marks row accepts pointer events.
 */
export function CompareHud({ side, focused, photo, info, onRate, onLabel }: CompareHudProps) {
  return (
    <>
      <div className={`compare-hud${focused ? " is-focused" : ""}`}>
        <div className="compare-hud__head">
          <span className={`compare-hud__tag${focused ? " compare-hud__tag--focused" : ""}`}>
            {side === "left" ? "基準" : "對比"}
            {focused ? " · 焦點" : ""}
          </span>
          <span className="compare-hud__name" title={photo.path}>
            {photo.name}
          </span>
        </div>
        <span className="compare-hud__params">{formatParams(info)}</span>
      </div>

      <div className="compare-marks" role="group" aria-label={`${photo.name} 的標記`}>
        <RatingStars rating={photo.rating} onRate={onRate} />
        <ColorLabelPicker label={photo.label} onChange={onLabel} />
      </div>
    </>
  );
}
