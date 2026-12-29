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

/**
 * Linear sensor histograms of one raw file, as returned by `analyze_raw_sensor`.
 *
 * Counts are WB neutral (black level subtracted, divided by the white level
 * span), so clipping and headroom describe the sensor itself.
 */
export interface RawSensorAnalysis {
  /** False for JPEG/PNG and for raw containers the decoder cannot read. */
  isRaw: boolean;
  /** False when the sensor is not a single plane Bayer layout. */
  supported: boolean;
  width: number;
  height: number;
  sampledPixels: number;
  /** Sampling stride: 2 normally, 4 above 60 MP. */
  step: number;
  blackLevels: number[];
  whiteLevels: number[];
  /** White balance as encoded in the file (RGBE order). */
  wbCoeffs: number[];
  /** 1024 linear bins, 0 = black, last bin = white or above. */
  linearRed: number[];
  linearGreen: number[];
  linearBlue: number[];
  /** Samples that reached the white level, per channel. */
  overflow: number[];
  /** How long the raw decode took, in milliseconds. */
  decodeMs: number;
}

/** A photo editor installed on this machine. */
export interface PhotoEditor {
  /** Stable identifier, e.g. `lightroom-classic`. */
  id: string;
  /** Name shown in the send menu. */
  name: string;
  /** Absolute path of the executable. */
  path: string;
}

export type EditorChoiceKind = "detected" | "custom" | "system";

/** Remembered send target, persisted in `localStorage`. */
export interface EditorChoice {
  kind: EditorChoiceKind;
  /** Set for `detected` choices only. */
  id: string | null;
  /** Shown in the menu and in the toast. */
  name: string;
  /** Executable path; `null` means "system default program". */
  path: string | null;
}

/** What one send action covers. */
export type SendScope = "current" | "filtered" | "all";
