import { useCallback, useEffect, useRef } from "react";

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
  onAnalysisChange: (state: AnalysisState, tier: RenderTier) => void;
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
  onAnalysisChange,
}: ViewerProps) {
  const handleRef = useRef<PhotoCanvasHandle | null>(null);

  // `Z` toggles between fit and 100%.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === "z" || event.key === "Z") {
        event.preventDefault();
        handleRef.current?.toggleZoom();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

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
