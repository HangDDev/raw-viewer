import { useEffect, useImperativeHandle, useRef } from "react";
import type { RefObject } from "react";

import type { PeakingColor, PeakingSensitivity } from "../analysisMath";
import { useImageAnalysis } from "../hooks/useImageAnalysis";
import type { AnalysisState } from "../hooks/useImageAnalysis";
import { usePhotoPreview } from "../hooks/usePhotoPreview";
import type { RenderTier } from "../hooks/usePhotoPreview";
import { orientationFromExif, useZoomPan } from "../hooks/useZoomPan";
import type { ZoomController, ZoomMode } from "../hooks/useZoomPan";
import type { ImageInfo, PhotoEntry } from "../types";
import { AnalysisMaskOverlay } from "./AnalysisMaskOverlay";

/** Imperative handles the owner needs for the global `Z` shortcut. */
export interface PhotoCanvasHandle {
  toggleZoom: () => void;
}

export interface PhotoCanvasState {
  percent: number;
  mode: ZoomMode;
  tier: RenderTier;
}

interface PhotoCanvasProps {
  photo: PhotoEntry;
  info: ImageInfo | null;
  thumbsVersion: number;
  onThumbsReady: () => void;
  /** Sidebar, clipping or peaking is on: run the pixel pipeline. */
  analyze: boolean;
  showClipping: boolean;
  showPeaking: boolean;
  peakingColor: PeakingColor;
  peakingSensitivity: PeakingSensitivity;
  /** Compare mode: shared view store (omit for the single view). */
  shared?: ZoomController;
  /** Compare mode: common fit scale so both panes fit identically. */
  fitScaleOverride?: number;
  /** Defaults to the photo path; compare passes a stable key. */
  resetKey?: string;
  handleRef?: RefObject<PhotoCanvasHandle | null>;
  onZoomChange?: (state: PhotoCanvasState) => void;
  onAnalysisChange?: (state: AnalysisState, tier: RenderTier) => void;
  /** Compare mode: click routing for the keyboard focus. */
  onActivate?: () => void;
  className?: string;
}

/**
 * One photo: progressive fast -> full preview, EXIF orientation, analysis
 * overlays and the shared zoom pipeline.
 *
 * Deliberately binds **no** global shortcut: the owner (single view or compare
 * view) owns `Z` so two panes can never fight over it.
 */
export function PhotoCanvas({
  photo,
  info,
  thumbsVersion,
  onThumbsReady,
  analyze,
  showClipping,
  showPeaking,
  peakingColor,
  peakingSensitivity,
  shared,
  fitScaleOverride,
  resetKey,
  handleRef,
  onZoomChange,
  onAnalysisChange,
  onActivate,
  className: extraClassName,
}: PhotoCanvasProps) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const preview = usePhotoPreview({ photo, thumbsVersion, onThumbsReady });

  const zoom = useZoomPan({
    displayWidth: preview.displayed?.width ?? 0,
    displayHeight: preview.displayed?.height ?? 0,
    referenceWidth: info?.width ?? preview.displayed?.width ?? 0,
    referenceHeight: info?.height ?? preview.displayed?.height ?? 0,
    orientation: orientationFromExif(info?.orientation),
    resetKey: resetKey ?? photo.path,
    viewportRef,
    shared,
    fitScaleOverride,
  });

  // Zooming in always needs the full resolution preview.
  const { setForceFull } = preview;
  useEffect(() => {
    setForceFull(zoom.mode !== "fit");
  }, [setForceFull, zoom.mode]);

  useImperativeHandle(handleRef, () => ({ toggleZoom: zoom.toggleZoom }), [zoom.toggleZoom]);

  const analysis = useImageAnalysis({
    url: preview.displayed?.src ?? null,
    tier: preview.displayed?.tier ?? null,
    enabled: analyze,
    wantClipping: showClipping,
    wantPeaking: showPeaking,
    peakingColor,
    peakingSensitivity,
  });

  // Never paint a mask that belongs to a different image.
  const clippingMask =
    analysis.mask && preview.displayed && analysis.mask.source === preview.displayed.src ? analysis.mask : null;
  const peakingMask =
    analysis.peaking && preview.displayed && analysis.peaking.source === preview.displayed.src
      ? analysis.peaking
      : null;

  const tier = preview.displayed?.tier ?? "fast";
  const percent = zoom.percent;
  const mode = zoom.mode;

  useEffect(() => {
    onZoomChange?.({ percent, mode, tier });
  }, [mode, onZoomChange, percent, tier]);

  useEffect(() => {
    onAnalysisChange?.(analysis, tier);
  }, [analysis, onAnalysisChange, tier]);

  const className = [
    "viewer",
    zoom.isPanning ? "viewer--panning" : "",
    zoom.mode === "free" ? "viewer--zoomed" : "",
    extraClassName ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      ref={viewportRef}
      className={className}
      onPointerDown={(event) => {
        onActivate?.();
        zoom.handlePointerDown(event);
      }}
      onPointerMove={zoom.handlePointerMove}
      onPointerUp={zoom.handlePointerUp}
      onPointerCancel={zoom.handlePointerUp}
      onDoubleClick={zoom.handleDoubleClick}
    >
      {preview.displayed ? (
        <div className="viewer__stage" style={{ transform: zoom.transformStyle }}>
          <img
            className="viewer__image"
            src={preview.displayed.src}
            alt={photo.name}
            draggable={false}
            decoding="async"
            fetchPriority={preview.displayed.tier === "full" ? "high" : "auto"}
          />
          {peakingMask ? <AnalysisMaskOverlay mask={peakingMask} kind="peaking" /> : null}
          {/* Clipping warnings stay on top so peaking can never hide them. */}
          {clippingMask ? <AnalysisMaskOverlay mask={clippingMask} kind="clipping" /> : null}
        </div>
      ) : null}

      {preview.showSpinner ? <div className="viewer__spinner" role="status" aria-label="載入中" /> : null}

      {preview.error ? <p className="viewer__error">{preview.error}</p> : null}
    </div>
  );
}
