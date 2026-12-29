import { useEffect, useRef } from "react";

import { fetchThumbs } from "../api";
import { hasThumb, putThumb } from "../imageCache";
import type { PhotoEntry } from "../types";

/** Upper bound for one IPC batch (a frame of 24 thumbnails is ~5 MB). */
const BATCH_SIZE = 24;

/**
 * Fetches the thumbnails of the filmstrip's visible window.
 *
 * Deliberately does **not** call the backend `prefetch` command: that command
 * replaces the scheduler window used for photo navigation, and the filmstrip
 * must not disturb it. `fetch_thumbs` already extracts on demand and fills the
 * shared cache, so scrolling stays warm without any extra interface.
 */
export function useFilmstripThumbs(
  photos: PhotoEntry[],
  start: number,
  end: number,
  onUpdate: () => void,
): void {
  const inFlightRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (photos.length === 0 || end < start) return undefined;

    const controller = new AbortController();
    const missing: string[] = [];

    for (let index = start; index <= end; index += 1) {
      const path = photos[index]?.path;
      if (!path || hasThumb(path) || inFlightRef.current.has(path)) continue;
      missing.push(path);
    }

    if (missing.length === 0) return undefined;

    const pending = missing;

    void (async () => {
      for (let offset = 0; offset < pending.length; offset += BATCH_SIZE) {
        if (controller.signal.aborted) return;

        // Track in-flight paths per chunk so an early abort never strands
        // unstarted chunks permanently inside `inFlightRef`.
        const chunk = pending
          .slice(offset, offset + BATCH_SIZE)
          .filter((path) => !hasThumb(path) && !inFlightRef.current.has(path));
        if (chunk.length === 0) continue;

        chunk.forEach((path) => inFlightRef.current.add(path));
        try {
          const payloads = await fetchThumbs(chunk);
          if (controller.signal.aborted) return;

          let added = 0;
          for (const payload of payloads) {
            if (putThumb(payload)) added += 1;
          }
          if (added > 0) onUpdate();
        } catch {
          /* a missing thumbnail must never break scrolling */
        } finally {
          chunk.forEach((path) => inFlightRef.current.delete(path));
        }
      }
    })();

    return () => controller.abort();
  }, [end, onUpdate, photos, start]);
}
