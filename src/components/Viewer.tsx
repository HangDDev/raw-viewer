import { useCallback, useEffect, useRef, type RefObject } from "react";

import type { PeakingColor, PeakingSensitivity } from "../analysisMath";
import type { AnalysisState } from "../hooks/useImageAnalysis";
import type { RenderTier } from "../hooks/usePhotoPreview";
import type { ZoomMode } from "../hooks/useZoomPan";
import type { ImageInfo, PhotoEntry } from "../types";
import { PhotoCanvas } from "./PhotoCanvas";
import type { PhotoCanvasHandle, PhotoCanvasState } from "./PhotoCanvas";

export type { RenderTier } from "../hooks/usePhotoPreview";

export interface ViewerState {
  percent: number;
  mode: ZoomMode;
  tier: RenderTier;
}

interface ViewerProps {
  photo: PhotoEntry;
  info: ImageInfo | null;
  /** Bumped by the preloader whenever new previews landed in the cache. */
  thumbsVersion: number;
  /** Asks the app to re-render after new previews were stored. */
  onThumbsReady: () => void;
  onStateChange: (state: ViewerState) => void;
  /** Sidebar, clipping or peaking is on: run the pixel pipeline. */
  analyze: boolean;
  showClipping: boolean;
  showPeaking: boolean;
  peakingColor: PeakingColor;
  peakingSensitivity: PeakingSensitivity;
  /** True while a modal dialog owns the keyboard. */
  shortcutsDisabled?: boolean;
  /** Optional handle exposed so UI buttons (e.g. StatusBar) can toggle fit/100%. */
  zoomHandleRef?: RefObject<PhotoCanvasHandle | null>;
  onAnalysisChange: (state: AnalysisState, tier: RenderTier) => void;
}

function isEditableTarget(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  return Boolean(element && (element.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(element.tagName)));
}

/**
 * Single photo view.
 *
 * All rendering lives in `PhotoCanvas` (shared with the compare view); this
 * wrapper only owns the global `Z` shortcut and forwards the reported state.
 */
export function Viewer({
  photo,
  info,
  thumbsVersion,
  onThumbsReady,
  onStateChange,
  analyze,
  showClipping,
  showPeaking,
  peakingColor,
  peakingSensitivity,
  shortcutsDisabled = false,
  zoomHandleRef,
  onAnalysisChange,
}: ViewerProps) {
  const localHandleRef = useRef<PhotoCanvasHandle | null>(null);
  const handleRef = zoomHandleRef ?? localHandleRef;

  // `Z` toggles between fit and 100%, never intercepting text input, modifiers
  // (e.g. Ctrl+Z) or active modal dialogs.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || shortcutsDisabled) return;
      if (isEditableTarget(event.target)) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.code === "KeyZ") {
        event.preventDefault();
        handleRef.current?.toggleZoom();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [shortcutsDisabled]);

  const handleZoom = useCallback((state: PhotoCanvasState) => onStateChange(state), [onStateChange]);

  return (
    <PhotoCanvas
      photo={photo}
      info={info}
      thumbsVersion={thumbsVersion}
      onThumbsReady={onThumbsReady}
      analyze={analyze}
      showClipping={showClipping}
      showPeaking={showPeaking}
      peakingColor={peakingColor}
      peakingSensitivity={peakingSensitivity}
      handleRef={handleRef}
      onZoomChange={handleZoom}
      onAnalysisChange={onAnalysisChange}
    />
  );
}
