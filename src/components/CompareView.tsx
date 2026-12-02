import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { PeakingColor, PeakingSensitivity } from "../analysisMath";
import type { AnalysisState } from "../hooks/useImageAnalysis";
import type { RenderTier } from "../hooks/usePhotoPreview";
import { orientationFromExif } from "../hooks/useZoomPan";
import type { CompareSide, ImageInfo, PhotoEntry } from "../types";
import { IDENTITY_SNAPSHOT, fitScaleFor } from "../zoomSync";
import type { PaneGeometry, ZoomSnapshot } from "../zoomSync";
import { CompareHud } from "./CompareHud";
import { PhotoCanvas } from "./PhotoCanvas";
import type { PhotoCanvasHandle, PhotoCanvasState } from "./PhotoCanvas";

interface AnalysisPayload {
  state: AnalysisState;
  tier: RenderTier;
}

interface CompareViewProps {
  anchor: PhotoEntry;
  candidate: PhotoEntry;
  infos: Record<string, ImageInfo>;
  thumbsVersion: number;
  onThumbsReady: () => void;
  focusSide: CompareSide;
  onFocus: (side: CompareSide) => void;
  sync: boolean;
  onToggleSync: () => void;
  onSwap: () => void;
  onPromote: () => void;
  /** Sidebar on: only the focused pane runs the histogram pass. */
  inspector: boolean;
  showClipping: boolean;
  showPeaking: boolean;
  peakingColor: PeakingColor;
  peakingSensitivity: PeakingSensitivity;
  onStateChange: (state: PhotoCanvasState) => void;
  onAnalysisChange: (state: AnalysisState, tier: RenderTier) => void;
  onRate: (rating: number, path: string) => void;
  onLabel: (label: string | null, path: string) => void;
  ensureInfo: (path: string) => void;
}

/** Stable reset key: navigating the right pane must not reset the zoom. */
const SHARED_RESET_KEY = "compare";

function geometryOf(info: ImageInfo | undefined): PaneGeometry {
  const orientation = orientationFromExif(info?.orientation);
  return {
    referenceWidth: info?.width ?? 0,
    referenceHeight: info?.height ?? 0,
    rotation: orientation.rotation,
    mirrorX: orientation.mirrorX,
    mirrorY: orientation.mirrorY,
  };
}

/**
 * Side-by-side comparison of two photos.
 *
 * Both panes share one `ZoomSnapshot`, projected into their own sensor geometry,
 * so a wheel zoom / drag / `Z` on either side updates both with identical
 * magnification (1:1 pixel alignment for equally sized photos) and the same
 * relative framing when the sizes differ.
 */
export function CompareView({
  anchor,
  candidate,
  infos,
  thumbsVersion,
  onThumbsReady,
  focusSide,
  onFocus,
  sync,
  onToggleSync,
  onSwap,
  onPromote,
  inspector,
  showClipping,
  showPeaking,
  peakingColor,
  peakingSensitivity,
  onStateChange,
  onAnalysisChange,
  onRate,
  onLabel,
  ensureInfo,
}: CompareViewProps) {
  const [sharedSnapshot, setSharedSnapshot] = useState<ZoomSnapshot>(IDENTITY_SNAPSHOT);
  const [leftSnapshot, setLeftSnapshot] = useState<ZoomSnapshot>(IDENTITY_SNAPSHOT);
  const [rightSnapshot, setRightSnapshot] = useState<ZoomSnapshot>(IDENTITY_SNAPSHOT);
  const [leftState, setLeftState] = useState<PhotoCanvasState | null>(null);
  const [rightState, setRightState] = useState<PhotoCanvasState | null>(null);
  const [leftAnalysis, setLeftAnalysis] = useState<AnalysisPayload | null>(null);
  const [rightAnalysis, setRightAnalysis] = useState<AnalysisPayload | null>(null);
  const [paneSize, setPaneSize] = useState({ width: 0, height: 0 });

  const paneRef = useRef<HTMLDivElement>(null);
  const leftHandle = useRef<PhotoCanvasHandle | null>(null);
  const rightHandle = useRef<PhotoCanvasHandle | null>(null);

  // Both panes are 50/50, so one measurement serves the common fit.
  useEffect(() => {
    const element = paneRef.current;
    if (!element) return undefined;

    const measure = () => {
      setPaneSize((previous: { width: number; height: number }) => {
        const width = element.clientWidth;
        const height = element.clientHeight;
        return previous.width === width && previous.height === height ? previous : { width, height };
      });
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const leftGeometry = useMemo(() => geometryOf(infos[anchor.path]), [anchor.path, infos]);
  const rightGeometry = useMemo(() => geometryOf(infos[candidate.path]), [candidate.path, infos]);

  // "fit" must mean the same magnification on both sides.
  const commonFit = useMemo(() => {
    if (leftGeometry.referenceWidth <= 0 || rightGeometry.referenceWidth <= 0) return undefined;
    return Math.min(
      fitScaleFor(paneSize.width, paneSize.height, leftGeometry),
      fitScaleFor(paneSize.width, paneSize.height, rightGeometry),
    );
  }, [leftGeometry, paneSize.height, paneSize.width, rightGeometry]);

  const leftController = useMemo(
    () => ({
      snapshot: sync ? sharedSnapshot : leftSnapshot,
      setSnapshot: sync ? setSharedSnapshot : setLeftSnapshot,
    }),
    [leftSnapshot, sharedSnapshot, sync],
  );

  const rightController = useMemo(
    () => ({
      snapshot: sync ? sharedSnapshot : rightSnapshot,
      setSnapshot: sync ? setSharedSnapshot : setRightSnapshot,
    }),
    [rightSnapshot, sharedSnapshot, sync],
  );

  /** Seeds the stores *before* flipping the flag, so nothing jumps. */
  const handleToggleSync = useCallback(() => {
    if (sync) {
      setLeftSnapshot(sharedSnapshot);
      setRightSnapshot(sharedSnapshot);
    } else {
      setSharedSnapshot(focusSide === "left" ? leftSnapshot : rightSnapshot);
    }
    onToggleSync();
  }, [focusSide, leftSnapshot, onToggleSync, rightSnapshot, sharedSnapshot, sync]);

  // One `Z` for the whole split view: the focused pane leads (both when synced).
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key !== "z" && event.key !== "Z") return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;

      event.preventDefault();
      const handle = focusSide === "left" ? leftHandle.current : rightHandle.current;
      handle?.toggleZoom();
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [focusSide]);

  // The anchor may sit outside the preload window: make sure its EXIF arrives.
  useEffect(() => {
    ensureInfo(anchor.path);
  }, [anchor.path, ensureInfo]);

  const handleLeftAnalysis = useCallback(
    (state: AnalysisState, tier: RenderTier) => setLeftAnalysis({ state, tier }),
    [],
  );
  const handleRightAnalysis = useCallback(
    (state: AnalysisState, tier: RenderTier) => setRightAnalysis({ state, tier }),
    [],
  );

  // The sidebar and the status bar follow the focused pane.
  useEffect(() => {
    const state = focusSide === "left" ? leftState : rightState;
    if (state) onStateChange(state);
  }, [focusSide, leftState, onStateChange, rightState]);

  useEffect(() => {
    const payload = focusSide === "left" ? leftAnalysis : rightAnalysis;
    if (payload) onAnalysisChange(payload.state, payload.tier);
  }, [focusSide, leftAnalysis, onAnalysisChange, rightAnalysis]);

  // Overlays are needed on both panes; the histogram only on the focused one.
  const analyzeLeft = showClipping || showPeaking || (inspector && focusSide === "left");
  const analyzeRight = showClipping || showPeaking || (inspector && focusSide === "right");

  const renderPane = (side: CompareSide) => {
    const photo = side === "left" ? anchor : candidate;
    const info = infos[photo.path] ?? null;
    const focused = focusSide === side;

    return (
      <div
        key={side}
        ref={side === "left" ? paneRef : undefined}
        className={`compare__pane${focused ? " is-focused" : ""}`}
        onPointerDownCapture={() => onFocus(side)}
      >
        <PhotoCanvas
          photo={photo}
          info={info}
          thumbsVersion={thumbsVersion}
          onThumbsReady={onThumbsReady}
          analyze={side === "left" ? analyzeLeft : analyzeRight}
          showClipping={showClipping}
          showPeaking={showPeaking}
          peakingColor={peakingColor}
          peakingSensitivity={peakingSensitivity}
          shared={side === "left" ? leftController : rightController}
          fitScaleOverride={commonFit}
          resetKey={SHARED_RESET_KEY}
          handleRef={side === "left" ? leftHandle : rightHandle}
          onZoomChange={side === "left" ? setLeftState : setRightState}
          onAnalysisChange={side === "left" ? handleLeftAnalysis : handleRightAnalysis}
        />

        {/* Sibling of the viewer, so the marks stay clickable (the viewer
            captures the pointer for panning). */}
        <CompareHud
          side={side}
          photo={photo}
          info={info}
          onRate={(rating) => onRate(rating, photo.path)}
          onLabel={(label) => onLabel(label, photo.path)}
        />
      </div>
    );
  };

  return (
    <div className="compare">
      {renderPane("left")}

      <div className="compare__divider">
        <div className="compare__controls" role="group" aria-label="對比控制">
          <button
            type="button"
            className={`compare__control${sync ? " is-on" : ""}`}
            title="同步縮放與平移（關閉後可單獨調整單側）"
            onClick={handleToggleSync}
          >
            {sync ? "同步" : "獨立"}
          </button>
          <button type="button" className="compare__control" title="互換左右 (Shift+C)" onClick={onSwap}>
            ⇄
          </button>
          <button type="button" className="compare__control" title="將右側設為基準" onClick={onPromote}>
            基準
          </button>
        </div>
      </div>

      {renderPane("right")}
    </div>
  );
}
