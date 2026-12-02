import type { ThumbPayload } from "./types";

/**
 * Two level frontend cache for the fast previews.
 *
 * Blob URLs are tiny (~200 KB per photo) so the whole sliding window is kept;
 * decoded bitmaps are much larger (~7 MB at 1600 px), therefore only a handful
 * are decoded ahead and the rest are decoded on arrival in a few milliseconds.
 */
const THUMB_LIMIT = 150;
const DECODED_THUMB_LIMIT = 12;
const DECODED_FULL_LIMIT = 2;

export interface ThumbRecord {
  url: string;
  width: number;
  height: number;
  orientation: number;
  fullWidth: number;
  fullHeight: number;
  generated: boolean;
}

const thumbs = new Map<string, ThumbRecord>();
const decodedThumbs = new Map<string, HTMLImageElement>();
const decodedFull = new Map<string, HTMLImageElement>();

export function getThumb(path: string): ThumbRecord | undefined {
  return thumbs.get(path);
}

/** Marks a preview as recently used so it is evicted last. */
export function touchThumb(path: string): void {
  const thumb = thumbs.get(path);
  if (!thumb) return;

  thumbs.delete(path);
  thumbs.set(path, thumb);
}

export function hasThumb(path: string): boolean {
  return thumbs.has(path);
}

/** Stores a fetched preview; returns true when it was not cached before. */
export function putThumb(payload: ThumbPayload): boolean {
  if (thumbs.has(payload.path)) return false;

  thumbs.set(payload.path, {
    url: URL.createObjectURL(payload.blob),
    width: payload.width,
    height: payload.height,
    orientation: payload.orientation,
    fullWidth: payload.fullWidth,
    fullHeight: payload.fullHeight,
    generated: payload.generated,
  });

  while (thumbs.size > THUMB_LIMIT) {
    const oldest = thumbs.keys().next();
    if (oldest.done) break;

    thumbs.delete(oldest.value);
    forgetDecoded(oldest.value);
  }

  return true;
}

function forgetDecoded(path: string): void {
  const thumb = decodedThumbs.get(path);
  if (thumb) {
    thumb.src = "";
    decodedThumbs.delete(path);
  }
}

function remember(map: Map<string, HTMLImageElement>, key: string, image: HTMLImageElement, limit: number): void {
  const existing = map.get(key);
  if (existing && existing !== image) existing.src = "";

  map.delete(key);
  map.set(key, image);

  while (map.size > limit) {
    const oldest = map.keys().next();
    if (oldest.done) break;

    const evicted = map.get(oldest.value);
    map.delete(oldest.value);
    if (evicted) evicted.src = "";
  }
}

function get(map: Map<string, HTMLImageElement>, key: string): HTMLImageElement | undefined {
  const image = map.get(key);
  if (!image || !image.complete || image.naturalWidth === 0) return undefined;

  // Refresh the LRU position.
  map.delete(key);
  map.set(key, image);
  return image;
}

export function rememberDecodedThumb(path: string, image: HTMLImageElement): void {
  remember(decodedThumbs, path, image, DECODED_THUMB_LIMIT);
}

export function rememberDecodedFull(url: string, image: HTMLImageElement): void {
  remember(decodedFull, url, image, DECODED_FULL_LIMIT);
}

export function getDecodedFull(url: string): HTMLImageElement | undefined {
  return get(decodedFull, url);
}

