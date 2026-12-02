export type CompareSide = "left" | "right";

export interface PhotoEntry {
  /** Absolute path of the image file. */
  path: string;
  /** File name including extension. */
  name: string;
  /** Lower-case extension without the dot. */
  ext: string;
  /** File size in bytes. */
  size: number;
  /** `xmp:Rating` from the sidecar, 0 = unrated. */
  rating: number;
  /** `xmp:Label` from the sidecar, `null` = no colour. */
  label: string | null;
}

/** Rating and label returned after a sidecar write. */
export interface PhotoMeta {
  rating: number;
  label: string | null;
}

export interface ImageInfo {
  /** Full (sensor) width, falls back to the preview width. */
  width: number;
  /** Full (sensor) height, falls back to the preview height. */
  height: number;
  /** EXIF orientation, 1 - 8. */
  orientation: number;
  previewWidth: number;
  previewHeight: number;
  /** Exposure time as `1/250`, `2` or `1.3` (seconds). */
  exposureTime: string | null;
  fNumber: number | null;
  iso: number | null;
  focalLength: number | null;
}

/** Metadata of one thumbnail inside a binary batch frame. */
export interface ThumbMeta {
  path: string;
  width: number;
  height: number;
  orientation: number;
  fullWidth: number;
  fullHeight: number;
  offset: number;
  length: number;
  generated: boolean;
}

/** A parsed thumbnail: metadata plus its JPEG blob. */
export interface ThumbPayload {
  path: string;
  width: number;
  height: number;
  orientation: number;
  /** Sensor dimensions (0 when unknown). */
  fullWidth: number;
  fullHeight: number;
  /** True when the backend had to decode and downscale the preview. */
  generated: boolean;
  blob: Blob;
}
