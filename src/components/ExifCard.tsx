import type { ImageInfo, PhotoEntry } from "../types";
import { ColorLabelPicker } from "./ColorLabelPicker";
import { RatingStars } from "./RatingStars";

interface ExifCardProps {
  photo: PhotoEntry;
  info: ImageInfo | null;
  onRate?: (rating: number) => void;
  onLabel?: (label: string | null) => void;
}

function fileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** Shooting parameters of the current photo. */
export function ExifCard({ photo, info, onRate, onLabel }: ExifCardProps) {
  const aperture = info?.fNumber ? `f/${info.fNumber.toFixed(1).replace(/\.0$/, "")}` : "—";
  const shutter = info?.exposureTime ? `${info.exposureTime}s` : "—";
  const focal = info?.focalLength ? `${Math.round(info.focalLength)}mm` : "—";
  const iso = info?.iso ? info.iso.toLocaleString("en-US") : "—";

  const rows: [string, string][] = [
    ["快門", shutter],
    ["光圈", aperture],
    ["ISO", iso],
    ["焦距", focal],
    ["尺寸", info ? `${info.width} × ${info.height}` : "—"],
    ["檔案", fileSize(photo.size)],
  ];

  return (
    <section className="exif" aria-label="拍攝參數">
      <header className="exif__header">
        <span className="exif__title">拍攝參數</span>
      </header>

      <div className="exif__grid">
        {rows.map(([label, value]) => (
          <div key={label} className="exif__row">
            <span className="exif__label">{label}</span>
            <span className="exif__value">{value}</span>
          </div>
        ))}
      </div>

      <div className="exif__marks">
        <RatingStars rating={photo.rating} onRate={onRate} size="sm" />
        <ColorLabelPicker label={photo.label} onChange={onLabel} size="sm" />
      </div>
    </section>
  );
}
