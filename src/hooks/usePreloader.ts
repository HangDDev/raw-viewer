import { useEffect, useRef } from "react";

import { fetchThumbs, prefetchImages } from "../api";
import { getThumb, hasThumb, putThumb, rememberDecodedThumb } from "../imageCache";
import type { PhotoEntry } from "../types";

/**
 * Forward biased window: +1 ... +15 ahead, -1 ... -5 behind, nearest first.
 * 20 previews at ~200 KB each keep the RAM footprint around 4 MB.
 */
const PREFETCH_OFFSETS = [1, 2, -1, 3, -2, 4, 5, -3, 6, 7, -4, 8, 9, 10, -5, 11, 12, 13, 14, 15];

/** The nearest successors are fetched in their own batch so they arrive first. */
const HOT_COUNT = 2;
/** Upper bound for one IPC batch (keeps a single frame a few MB large). */
const BATCH_SIZE = 12;
/** Only this many previews are decoded ahead (a bitmap is ~7 MB at 1600 px). */
const DECODE_AHEAD = 4;

/**
 * Sliding window preloader for the fast previews.
 *
 * 1. registers the window with the Rust scheduler,
 * 2. fetches the missing previews through one binary IPC batch per group,
 * 3. decodes only the nearest few, sequentially, so at most one decode is ever
 *    in flight and the photo on screen is never starved.
 */
export function usePreloader(photos: PhotoEntry[], index: number, onUpdate: () => void): void {
  const inFlightRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (photos.length === 0) return undefined;

    const controller = new AbortController();
    const currentPath = photos[index]?.path ?? null;

    const ordered: string[] = [];
    for (const offset of PREFETCH_OFFSETS) {
      const target = index + offset;
      if (target < 0 || target >= photos.length) continue;

      const path = photos[target].path;
      if (path === currentPath || ordered.includes(path)) continue;
      ordered.push(path);
    }

    if (ordered.length === 0) return undefined;

    // Layer 1: register the window so the backend workers extract it.
    void prefetchImages(ordered).catch(() => {
      /* a failing neighbour must never break navigation */
    });

    const fetchInto = async (paths: string[]) => {
      if (paths.length === 0) return;

      paths.forEach((path) => inFlightRef.current.add(path));
      try {
        const payloads = await fetchThumbs(paths);
        if (controller.signal.aborted) return;

        let added = 0;
        for (const payload of payloads) {
          if (putThumb(payload)) added += 1;
        }
        if (added > 0) onUpdate();
      } catch {
        /* ignore: the viewer reports real failures */
      } finally {
        paths.forEach((path) => inFlightRef.current.delete(path));
      }
    };

    const decodeAhead = async (paths: string[]) => {
      for (const path of paths) {
        if (controller.signal.aborted) return;

        const thumb = getThumb(path);
        if (!thumb) continue;

        const image = new Image();
        image.decoding = "async";
        image.fetchPriority = "low";
        image.src = thumb.url;

        try {
          await image.decode();
        } catch {
          continue;
        }

        if (controller.signal.aborted) {
          image.src = "";
          return;
        }
        rememberDecodedThumb(path, image);
      }
    };

    void (async () => {
      const missing = ordered.filter((path) => !hasThumb(path) && !inFlightRef.current.has(path));

      // 2a: the two nearest successors first, so pressing -> is instant.
      const hot = missing.slice(0, HOT_COUNT);
      if (hot.length > 0) {
        await fetchInto(hot);
        await decodeAhead(hot);
        if (controller.signal.aborted) return;
      }

      // 2b: decode what is already cached (cheap RAM/disk hits).
      await decodeAhead(ordered.filter((path) => hasThumb(path)).slice(0, DECODE_AHEAD));
      if (controller.signal.aborted) return;

      // 2c: the rest of the window, in batches.
      const rest = missing.slice(HOT_COUNT);
      for (let start = 0; start < rest.length; start += BATCH_SIZE) {
        if (controller.signal.aborted) return;
        await fetchInto(rest.slice(start, start + BATCH_SIZE));
      }
    })();

    return () => controller.abort();
  }, [index, onUpdate, photos]);
}


