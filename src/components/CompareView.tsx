import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";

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
  /** True while a modal dialog owns the keyboard. */
  shortcutsDisabled?: boolean;
  /** Optional handle exposed so UI buttons (e.g. StatusBar) can toggle fit/100%. */
  zoomHandleRef?: RefObject<PhotoCanvasHandle | null>;
  onStateChange: (state: PhotoCanvasState) => void;
  onAnalysisChange: (state: AnalysisState, tier: RenderTier) => void;
  onRate: (rating: number, path: string) => void;
  onLabel: (label: string | null, path: string) => void;
  ensureInfo: (path: string) => void;
}

/** Stable reset key: navigating the right pane must not reset the zoom. */
const SHARED_RESET_KEY = "compare";

/** The divider never squeezes a pane below 15% of the workspace. */
const MIN_SPLIT = 0.15;
const MAX_SPLIT = 0.85;
const DEFAULT_SPLIT = 0.5;

interface PaneSize {
  width: number;
  height: number;
}

const EMPTY_SIZE: PaneSize = { width: 0, height: 0 };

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
  shortcutsDisabled = false,
  zoomHandleRef,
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
  const [leftPane, setLeftPane] = useState<PaneSize>(EMPTY_SIZE);
  const [rightPane, setRightPane] = useState<PaneSize>(EMPTY_SIZE);
  /** Left pane share of the workspace, session only. */
  const [splitRatio, setSplitRatio] = useState(DEFAULT_SPLIT);
  const [dragging, setDragging] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const leftPaneRef = useRef<HTMLDivElement>(null);
  const rightPaneRef = useRef<HTMLDivElement>(null);
  const leftHandle = useRef<PhotoCanvasHandle | null>(null);
  const rightHandle = useRef<PhotoCanvasHandle | null>(null);

  useImperativeHandle(
    zoomHandleRef,
    () => ({
      toggleZoom: () => {
        const handle = focusSide === "left" ? leftHandle.current : rightHandle.current;
        handle?.toggleZoom();
      },
    }),
    [focusSide],
  );

  // The panes no longer share a width: each one is measured on its own so the
  // common fit follows the divider while it is dragged.
  useEffect(() => {
    const left = leftPaneRef.current;
    const right = rightPaneRef.current;
    if (!left || !right) return undefined;

    const measureLeft = () => {
      setLeftPane((previous) => {
        const width = left.clientWidth;
        const height = left.clientHeight;
        return previous.width === width && previous.height === height ? previous : { width, height };
      });
    };

    const measureRight = () => {
      setRightPane((previous) => {
        const width = right.clientWidth;
        const height = right.clientHeight;
        return previous.width === width && previous.height === height ? previous : { width, height };
      });
    };

    measureLeft();
    measureRight();

    const leftObserver = new ResizeObserver(measureLeft);
    const rightObserver = new ResizeObserver(measureRight);
    leftObserver.observe(left);
    rightObserver.observe(right);

    return () => {
      leftObserver.disconnect();
      rightObserver.disconnect();
    };
  }, []);

  const leftGeometry = useMemo(() => geometryOf(infos[anchor.path]), [anchor.path, infos]);
  const rightGeometry = useMemo(() => geometryOf(infos[candidate.path]), [candidate.path, infos]);

  // "fit" must mean the same magnification on both sides, even when the
  // divider hands one pane a narrower box.
  const commonFit = useMemo(() => {
    if (leftGeometry.referenceWidth <= 0 || rightGeometry.referenceWidth <= 0) return undefined;

    const fits = [
      fitScaleFor(leftPane.width, leftPane.height, leftGeometry),
      fitScaleFor(rightPane.width, rightPane.height, rightGeometry),
    ].filter((scale) => scale > 0);

    return fits.length === 0 ? undefined : Math.min(...fits);
  }, [leftGeometry, leftPane.height, leftPane.width, rightGeometry, rightPane.height, rightPane.width]);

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

  /** Pointer position -> clamped split ratio, measured on the workspace box. */
  const updateSplit = useCallback((clientX: number) => {
    const element = containerRef.current;
    if (!element) return;

    const rect = element.getBoundingClientRect();
    if (rect.width <= 0) return;

    const ratio = (clientX - rect.left) / rect.width;
    setSplitRatio(Math.min(MAX_SPLIT, Math.max(MIN_SPLIT, ratio)));
  }, []);

  const handleDividerPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const target = event.target as HTMLElement | null;
      // The control capsule sits inside the divider: never start a drag on it.
      if (target?.closest(".compare__controls")) return;

      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      setDragging(true);
      updateSplit(event.clientX);
    },
    [updateSplit],
  );

  const handleDividerPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      // Without capture there is no drag in progress, so hovering costs nothing.
      if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
      updateSplit(event.clientX);
    },
    [updateSplit],
  );

  const handleDividerPointerUp = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setDragging(false);
  }, []);

  const handleDividerReset = useCallback(() => setSplitRatio(DEFAULT_SPLIT), []);

  const handleDividerKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    if (target?.closest(".compare__controls")) return;

    const step = 0.05;
    switch (event.key) {
      case "ArrowLeft":
        event.preventDefault();
        event.stopPropagation();
        setSplitRatio((ratio) => Math.max(MIN_SPLIT, ratio - step));
        break;
      case "ArrowRight":
        event.preventDefault();
        event.stopPropagation();
        setSplitRatio((ratio) => Math.min(MAX_SPLIT, ratio + step));
        break;
      case "Home":
        event.preventDefault();
        event.stopPropagation();
        setSplitRatio(MIN_SPLIT);
        break;
      case "End":
        event.preventDefault();
        event.stopPropagation();
        setSplitRatio(MAX_SPLIT);
        break;
      case "Enter":
      case "0":
        event.preventDefault();
        event.stopPropagation();
        setSplitRatio(DEFAULT_SPLIT);
        break;
      default:
        break;
    }
  }, []);

  // One `Z` for the whole split view: the focused pane leads (both when synced).
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || shortcutsDisabled) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) {
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.code !== "KeyZ") return;

      event.preventDefault();
      const handle = focusSide === "left" ? leftHandle.current : rightHandle.current;
      handle?.toggleZoom();
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [focusSide, shortcutsDisabled]);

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
        ref={side === "left" ? leftPaneRef : rightPaneRef}
        className={`compare__pane compare__pane--${side}${focused ? " is-focused" : ""}`}
        style={side === "left" ? { flex: `0 0 ${(splitRatio * 100).toFixed(2)}%` } : undefined}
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
          focused={focused}
          photo={photo}
          info={info}
          onRate={(rating) => onRate(rating, photo.path)}
          onLabel={(label) => onLabel(label, photo.path)}
        />
      </div>
    );
  };

  return (
    <div className={`compare${dragging ? " is-dragging" : ""}`} ref={containerRef}>
      {renderPane("left")}

      <div
        className="compare__divider"
        role="separator"
        tabIndex={0}
        aria-orientation="vertical"
        aria-label="拖曳或以左右方向鍵調整比例（雙擊或按 Enter 回復 50/50）"
        aria-valuenow={Math.round(splitRatio * 100)}
        aria-valuemin={Math.round(MIN_SPLIT * 100)}
        aria-valuemax={Math.round(MAX_SPLIT * 100)}
        onPointerDown={handleDividerPointerDown}
        onPointerMove={handleDividerPointerMove}
        onPointerUp={handleDividerPointerUp}
        onPointerCancel={handleDividerPointerUp}
        onDoubleClick={handleDividerReset}
        onKeyDown={handleDividerKeyDown}
      />

      {renderPane("right")}

      <div className="compare__controls" role="group" aria-label="對比控制">
        <button
          type="button"
          className={`compare__control${sync ? " is-on" : ""}`}
          aria-pressed={sync}
          title="同步縮放與平移（關閉後可單獨調整單側）"
          onClick={handleToggleSync}
        >
          {sync ? "同步" : "獨立"}
        </button>
        <button
          type="button"
          className="compare__control"
          aria-label="互換左右照片 (Shift+C)"
          title="互換左右 (Shift+C)"
          onClick={onSwap}
        >
          ⇄
        </button>
        <button
          type="button"
          className="compare__control"
          title="將右側照片設為新的基準"
          onClick={onPromote}
        >
          設為基準
        </button>
      </div>
    </div>
  );
}
