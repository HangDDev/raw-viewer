import { useEffect, useRef, useState } from "react";

import { fetchThumbs, previewUrl } from "../api";
import { getDecodedFull, getThumb, putThumb, rememberDecodedFull, touchThumb } from "../imageCache";
import { useImageAnalysis } from "../hooks/useImageAnalysis";
import type { AnalysisState } from "../hooks/useImageAnalysis";
import { useZoomPan } from "../hooks/useZoomPan";
import type { Orientation, ZoomMode } from "../hooks/useZoomPan";
import type { ImageInfo, PhotoEntry } from "../types";
import { ClippingOverlay } from "./ClippingOverlay";

export type RenderTier = "fast" | "full";

interface ViewerProps {
  photo: PhotoEntry;
  info: ImageInfo | null;
  /** Bumped by the preloader whenever new previews landed in the cache. */
  thumbsVersion: number;
  /** Asks the app to re-render after new previews were stored. */
  onThumbsReady: () => void;
  onStateChange: (state: { percent: number; mode: ZoomMode; tier: RenderTier }) => void;
  /** Sidebar open or clipping on: run the histogram pass. */
  analyze: boolean;
  /** `J`: build and paint the clipping mask. */
  showClipping: boolean;
  /** Reports histogram/clipping results to the inspector sidebar. */
  onAnalysisChange: (state: AnalysisState, tier: RenderTier) => void;
}

interface Displayed {
  path: string;
  src: string;
  width: number;
  height: number;
  tier: RenderTier;
}

/** Time the user has to rest before the fit view upgrades to the full preview. */
const FULL_DWELL_MS = 300;

/** EXIF orientation value (1 - 8) mapped to a CSS transform pipeline. */
function orientationFromExif(value: number | undefined): Orientation {
  switch (value) {
    case 2:
      return { rotation: 0, mirrorX: -1, mirrorY: 1 };
    case 3:
      return { rotation: 180, mirrorX: 1, mirrorY: 1 };
    case 4:
      return { rotation: 0, mirrorX: 1, mirrorY: -1 };
    case 5:
      return { rotation: 90, mirrorX: -1, mirrorY: 1 };
    case 6:
      return { rotation: 90, mirrorX: 1, mirrorY: 1 };
    case 7:
      return { rotation: -90, mirrorX: 1, mirrorY: -1 };
    case 8:
      return { rotation: -90, mirrorX: 1, mirrorY: 1 };
    default:
      return { rotation: 0, mirrorX: 1, mirrorY: 1 };
  }
}

export function Viewer({
  photo,
  info,
  thumbsVersion,
  onThumbsReady,
  onStateChange,
  analyze,
  showClipping,
  onAnalysisChange,
}: ViewerProps) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const [displayed, setDisplayed] = useState<Displayed | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [showSpinner, setShowSpinner] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dwelled, setDwelled] = useState(false);

  const requestIdRef = useRef(0);
  const onThumbsReadyRef = useRef(onThumbsReady);

  useEffect(() => {
    onThumbsReadyRef.current = onThumbsReady;
  }, [onThumbsReady]);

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

  const zoom = useZoomPan({
    displayWidth: displayed?.width ?? 0,
    displayHeight: displayed?.height ?? 0,
    referenceWidth: info?.width ?? displayed?.width ?? 0,
    referenceHeight: info?.height ?? displayed?.height ?? 0,
    orientation: orientationFromExif(info?.orientation),
    resetKey: photo.path,
    viewportRef,
  });

  // 100% inspection always needs the full resolution preview.
  const wantFull = dwelled || zoom.mode !== "fit";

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
      setDisplayed({ path: photo.path, src: url, width: image.naturalWidth, height: image.naturalHeight, tier: "full" });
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

  // `Z` toggles between fit and 100%.
  const { toggleZoom } = zoom;
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === "z" || event.key === "Z") {
        event.preventDefault();
        toggleZoom();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [toggleZoom]);

  useEffect(() => {
    onStateChange({ percent: zoom.percent, mode: zoom.mode, tier: displayed?.tier ?? "fast" });
  }, [displayed?.tier, onStateChange, zoom.mode, zoom.percent]);

  // Histogram / clipping analysis (worker based, only runs while the sidebar or
  // the clipping overlay is on).
  const analysis = useImageAnalysis({
    url: displayed?.src ?? null,
    tier: displayed?.tier ?? null,
    enabled: analyze,
    wantMask: showClipping,
  });

  // Never paint a mask that belongs to a different image.
  const mask = analysis.mask && displayed && analysis.mask.source === displayed.src ? analysis.mask : null;

  // The inspector sidebar lives in the app shell, so hand the results up.
  const tier = displayed?.tier ?? "fast";
  useEffect(() => {
    onAnalysisChange(analysis, tier);
  }, [analysis, onAnalysisChange, tier]);

  const className = ["viewer", zoom.isPanning ? "viewer--panning" : "", zoom.mode === "free" ? "viewer--zoomed" : ""]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      ref={viewportRef}
      className={className}
      onPointerDown={zoom.handlePointerDown}
      onPointerMove={zoom.handlePointerMove}
      onPointerUp={zoom.handlePointerUp}
      onPointerCancel={zoom.handlePointerUp}
      onDoubleClick={zoom.handleDoubleClick}
    >
      {displayed ? (
        <div className="viewer__stage" style={{ transform: zoom.transformStyle }}>
          <img
            className="viewer__image"
            src={displayed.src}
            alt={photo.name}
            draggable={false}
            decoding="async"
            fetchPriority={displayed.tier === "full" ? "high" : "auto"}
          />
          {mask ? <ClippingOverlay mask={mask} /> : null}
        </div>
      ) : null}

      {showSpinner ? <div className="viewer__spinner" role="status" aria-label="載入中" /> : null}

      {error ? <p className="viewer__error">{error}</p> : null}
    </div>
  );
}
