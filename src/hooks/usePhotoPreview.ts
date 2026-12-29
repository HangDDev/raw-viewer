import { useEffect, useRef, useState } from "react";

import { fetchThumbs, previewUrl } from "../api";
import {
  getDecodedFull,
  getThumb,
  pinThumb,
  putThumb,
  rememberDecodedFull,
  touchThumb,
  unpinThumb,
} from "../imageCache";
import type { PhotoEntry } from "../types";

export type RenderTier = "fast" | "full";

/** The image the viewer is currently showing for one photo. */
export interface Displayed {
  path: string;
  src: string;
  width: number;
  height: number;
  tier: RenderTier;
}

interface Options {
  photo: PhotoEntry;
  /** Bumped by the preloader whenever new previews landed in the cache. */
  thumbsVersion: number;
  onThumbsReady: () => void;
}

/** Time the user has to rest before the fit view upgrades to the full preview. */
const FULL_DWELL_MS = 300;

export interface PhotoPreview {
  displayed: Displayed | null;
  isLoading: boolean;
  showSpinner: boolean;
  error: string | null;
  /**
   * Zooming in demands the full resolution preview immediately. Exposed as a
   * state setter because the zoom hook itself needs `displayed` - passing the
   * flag as a prop would create a dependency cycle in the caller.
   */
  setForceFull: (value: boolean) => void;
}

/**
 * Fast preview -> full preview pipeline for a single photo.
 *
 * Extracted from the viewer so the single view and each compare pane share the
 * exact same behaviour: paint the cached fast preview immediately, fetch it on
 * demand when it is outside the preload window, then swap in the full
 * resolution preview once the user rests on the photo or zooms in.
 */
export function usePhotoPreview({ photo, thumbsVersion, onThumbsReady }: Options): PhotoPreview {
  const [displayed, setDisplayed] = useState<Displayed | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [showSpinner, setShowSpinner] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dwelled, setDwelled] = useState(false);
  const [forceFull, setForceFull] = useState(false);

  const requestIdRef = useRef(0);
  const onThumbsReadyRef = useRef(onThumbsReady);

  useEffect(() => {
    onThumbsReadyRef.current = onThumbsReady;
  }, [onThumbsReady]);

  // Keep the displayed photo's Blob URL alive for as long as this pane mounts it.
  useEffect(() => {
    pinThumb(photo.path);
    return () => unpinThumb(photo.path);
  }, [photo.path]);

  // ---- fast tier: paint the lightweight preview as soon as it is cached ----
  useEffect(() => {
    const thumb = getThumb(photo.path);
    if (!thumb) return;

    touchThumb(photo.path);
    setDisplayed((current) => {
      // Never downgrade a photo that already shows its full preview.
      if (current && current.path === photo.path && current.tier === "full") return current;
      return { path: photo.path, src: thumb.url, width: thumb.width, height: thumb.height, tier: "fast" };
    });
    setError(null);
    setIsLoading(false);
  }, [photo.path, thumbsVersion]);

  // Fetch the current photo on demand when it is outside the preload window.
  useEffect(() => {
    if (getThumb(photo.path)) return undefined;

    let cancelled = false;
    setIsLoading(true);

    void fetchThumbs([photo.path])
      .then((payloads) => {
        if (cancelled) return;
        if (payloads.length === 0) {
          setError(`無法讀取 ${photo.name} 的預覽圖`);
          setIsLoading(false);
          return;
        }

        let added = false;
        for (const payload of payloads) {
          added = putThumb(payload) || added;
        }
        if (added) onThumbsReadyRef.current();
      })
      .catch(() => {
        if (cancelled) return;
        setError(`無法讀取 ${photo.name} 的預覽圖`);
        setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [photo.name, photo.path]);

  // ---- dwell timer: upgrade the fit view after a short pause ----
  useEffect(() => {
    setDwelled(false);
    const timer = window.setTimeout(() => setDwelled(true), FULL_DWELL_MS);
    return () => window.clearTimeout(timer);
  }, [photo.path]);

  const wantFull = dwelled || forceFull;

  // ---- full tier: swap in the full resolution preview when needed ----
  useEffect(() => {
    if (!wantFull) return undefined;
    if (displayed && displayed.path === photo.path && displayed.tier === "full") return undefined;

    const requestId = ++requestIdRef.current;
    const controller = new AbortController();
    const url = previewUrl(photo.path);
    let cancelled = false;

    const isStale = () => cancelled || controller.signal.aborted || requestId !== requestIdRef.current;

    const show = (image: HTMLImageElement) => {
      if (isStale()) return;
      setDisplayed({
        path: photo.path,
        src: url,
        width: image.naturalWidth,
        height: image.naturalHeight,
        tier: "full",
      });
    };

    const warm = getDecodedFull(url);
    if (warm) {
      show(warm);
      return () => {
        cancelled = true;
        controller.abort();
      };
    }

    const image = new Image();
    image.decoding = "async";
    image.fetchPriority = "high";
    // Keeps the custom-protocol response CORS clean so the pixel pipeline can
    // read it (the Rust handler already answers with `Access-Control-Allow-Origin: *`).
    image.crossOrigin = "anonymous";

    const handleLoad = () => {
      void image.decode().then(
        () => {
          if (isStale()) return;
          rememberDecodedFull(url, image);
          show(image);
        },
        () => show(image),
      );
    };

    image.addEventListener("load", handleLoad);
    image.src = url;

    return () => {
      cancelled = true;
      controller.abort();
      image.removeEventListener("load", handleLoad);
      // Clearing the source aborts the in-flight preview:// request.
      image.src = "";
    };
  }, [displayed, photo.path, wantFull]);

  // Only show the spinner when a load actually takes a while.
  useEffect(() => {
    if (!isLoading) {
      setShowSpinner(false);
      return undefined;
    }

    const timer = window.setTimeout(() => setShowSpinner(true), 150);
    return () => window.clearTimeout(timer);
  }, [isLoading]);

  return { displayed, isLoading, showSpinner, error, setForceFull };
}
