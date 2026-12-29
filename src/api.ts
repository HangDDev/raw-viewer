import { convertFileSrc, invoke, isTauri } from "@tauri-apps/api/core";

import type {
  ImageInfo,
  PhotoEditor,
  PhotoEntry,
  PhotoMeta,
  RawSensorAnalysis,
  ThumbMeta,
  ThumbPayload,
} from "./types";

/** Must match `PREVIEW_SCHEME` in `src-tauri/src/lib.rs`. */
const PREVIEW_PROTOCOL = "preview";

/** Opens the native folder dialog in Rust and authorizes that folder. */
export function pickFolder(): Promise<string | null> {
  return invoke<string | null>("pick_folder");
}

/** Opens the native executable picker in Rust and trusts the chosen binary. */
export function pickCustomEditor(): Promise<string | null> {
  return invoke<string | null>("pick_custom_editor");
}

/** Lists the supported RAW / JPEG files of the currently authorized folder. */
export function listImages(folder: string): Promise<PhotoEntry[]> {
  return invoke<PhotoEntry[]>("scan_folder", { path: folder });
}

/** Returns sensor dimensions, orientation and fast preview size of one image. */
export function getImageInfo(path: string): Promise<ImageInfo> {
  return invoke<ImageInfo>("get_image_info", { path });
}

/**
 * Fetches a batch of fast previews as one binary IPC response.
 *
 * One request for many images avoids the per-host connection limit of the
 * WebView, which is what made navigation stall every few photos.
 */
export async function fetchThumbs(paths: string[]): Promise<ThumbPayload[]> {
  if (paths.length === 0) return [];

  const buffer = await invoke<ArrayBuffer>("fetch_thumbs", { paths });
  if (buffer.byteLength < 4) return [];
  const view = new DataView(buffer);
  const jsonLength = view.getUint32(0, true);
  if (4 + jsonLength > buffer.byteLength) return [];
  const json = new TextDecoder().decode(new Uint8Array(buffer, 4, jsonLength));
  const metas = JSON.parse(json) as ThumbMeta[];
  const payloadStart = 4 + jsonLength;

  return metas
    .filter((meta) => payloadStart + meta.offset + meta.length <= buffer.byteLength)
    .map((meta) => ({
      path: meta.path,
      width: meta.width,
      height: meta.height,
      orientation: meta.orientation,
      fullWidth: meta.fullWidth,
      fullHeight: meta.fullHeight,
      generated: meta.generated,
      blob: new Blob([new Uint8Array(buffer, payloadStart + meta.offset, meta.length)], { type: "image/jpeg" }),
    }));
}

/** Registers the sliding window so the backend workers extract it. */
export function prefetchImages(paths: string[]): Promise<void> {
  return invoke<void>("prefetch", { paths });
}

/** Queues the whole folder for low priority background warm-up. */
export function warmFolder(paths: string[]): Promise<void> {
  return invoke<void>("warm_folder", { paths });
}

/** Writes `xmp:Rating` into the sidecar (the RAW file is never touched). */
export function setRating(path: string, rating: number): Promise<PhotoMeta> {
  return invoke<PhotoMeta>("set_rating", { path, rating });
}

/** Writes or clears `xmp:Label` in the sidecar. */
export function setLabel(path: string, label: string | null): Promise<PhotoMeta> {
  return invoke<PhotoMeta>("set_label", { path, label });
}

export interface RejectResult {
  rejectedPath: string;
  name: string;
  depth: number;
}

/** Moves the photo (and its sidecar) into the `_Rejected` folder. */
export function rejectPhoto(path: string): Promise<RejectResult> {
  return invoke<RejectResult>("reject_photo", { path });
}

/** Must match `REJECT_FOLDER` in `src-tauri/src/reject.rs`. */
export const REJECT_FOLDER = "_Rejected";

/**
 * True when `folder` *is* a reject folder.
 *
 * The backend refuses to create a nested `_Rejected`, so the isolate action has
 * to be disabled while browsing the reject folder itself.
 */
export function isRejectFolder(folder: string | null): boolean {
  if (!folder) return false;

  const name = folder.split(/[\\/]+/).filter(Boolean).pop() ?? "";
  return name.toLowerCase() === REJECT_FOLDER.toLowerCase();
}

/** Restores the most recently rejected photo. */
export function undoReject(): Promise<PhotoEntry | null> {
  return invoke<PhotoEntry | null>("undo_reject");
}

/** How many reject operations can still be undone. */
export function rejectDepth(): Promise<number> {
  return invoke<number>("reject_depth");
}

/**
 * Decodes the raw mosaic and returns its linear sensor histograms.
 *
 * Only used when the sensor panel is open: a 45 MP decode takes 0.4 - 1.5 s,
 * so the normal browsing path must never call this.
 */
export function analyzeRawSensor(path: string): Promise<RawSensorAnalysis> {
  return invoke<RawSensorAnalysis>("analyze_raw_sensor", { path });
}

/**
 * Lists the photo editors installed on this machine.
 *
 * Only Windows can answer; elsewhere the list is empty and the UI offers the
 * system default program instead. Runs once per session.
 */
export function detectPhotoEditors(): Promise<PhotoEditor[]> {
  return invoke<PhotoEditor[]>("detect_photo_editors");
}

/**
 * Hands photos to a photo editor, or to the system default program when
 * `editorPath` is `null`.
 *
 * `stage` asks for the Lightroom staging folder (`_Selected`); the backend also
 * turns it on by itself when the target executable is Lightroom.
 *
 * Resolves with the number of files that were handed over.
 */
export function openInEditor(paths: string[], editorPath: string | null, stage = false): Promise<number> {
  return invoke<number>("open_in_editor", { paths, editorPath, stage });
}

/** How many photos are waiting in `<folder>/_Selected`. */
export function countSelectedPhotos(folder: string): Promise<number> {
  return invoke<number>("selected_count", { folder });
}

/** Moves the staged photos back into their folder; resolves with the count. */
export function restoreSelectedPhotos(folder: string): Promise<number> {
  return invoke<number>("restore_selected", { folder });
}

/**
 * Builds the URL of the full resolution preview.
 *
 * Only used for the 100% view, so at most one or two of these are in flight —
 * thumbnails travel through the IPC batch above instead.
 */
export function previewUrl(path: string): string {
  if (isTauri()) {
    return convertFileSrc(path, PREVIEW_PROTOCOL);
  }

  const isWindows = typeof navigator !== "undefined" && navigator.userAgent.includes("Windows");
  const origin = isWindows ? `http://${PREVIEW_PROTOCOL}.localhost` : `${PREVIEW_PROTOCOL}://localhost`;
  return `${origin}/image?path=${encodeURIComponent(path)}`;
}
