import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, RefObject } from "react";

import { effectiveSize, toScreen, toSnapshot } from "../zoomSync";
import type { PaneGeometry, ScreenTransform, ZoomSnapshot } from "../zoomSync";

export type ZoomMode = "fit" | "actual" | "free";

/** EXIF orientation mapped onto a CSS transform pipeline. */
export interface Orientation {
  /** Clockwise rotation in degrees. */
  rotation: number;
  mirrorX: 1 | -1;
  mirrorY: 1 | -1;
}

/** EXIF orientation value (1 - 8) mapped to a CSS transform pipeline. */
export function orientationFromExif(value: number | undefined): Orientation {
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

/**
 * A view store two panes can share (split-view comparison).
 *
 * Both panes project the same snapshot into their own geometry, so a wheel
 * zoom, a drag or `Z` on either side updates both immediately - no mirroring
 * effects, therefore no feedback loops.
 */
export interface ZoomController {
  snapshot: ZoomSnapshot;
  setSnapshot: (updater: ZoomSnapshot | ((current: ZoomSnapshot) => ZoomSnapshot)) => void;
}

interface UseZoomPanOptions {
  /** Natural size of the image that is currently rendered (preview or full). */
  displayWidth: number;
  displayHeight: number;
  /** Sensor dimensions: fit and 100% are always expressed in this space. */
  referenceWidth: number;
  referenceHeight: number;
  orientation: Orientation;
  /** Changing this key resets the view back to "fit" (ignored while shared). */
  resetKey: string;
  viewportRef: RefObject<HTMLDivElement | null>;
  /** Compare mode: read and write this store instead of the local state. */
  shared?: ZoomController;
  /** Compare mode: common fit scale so "fit" means the same on both sides. */
  fitScaleOverride?: number;
}

export interface ZoomPan {
  scale: number;
  mode: ZoomMode;
  percent: number;
  transformStyle: string;
  isPanning: boolean;
  toggleZoom: () => void;
  handlePointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  handlePointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
  handlePointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void;
  handleDoubleClick: (event: ReactMouseEvent<HTMLDivElement>) => void;
}

const MIN_SCALE = 0.05;
const MAX_SCALE = 16;
const WHEEL_SENSITIVITY = 0.0015;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/**
 * Fit / 100% / free zoom plus drag panning for a single image.
 *
 * The transform is `translate3d(x, y, 0) scale(s) rotate(r) scale(mx, my)`,
 * i.e. screen = t + s * R(r) * M * p for an image point p (relative to the
 * centre). Wheel zoom solves the inverse so the pixel under the cursor stays
 * under the cursor, which also works for rotated and mirrored images.
 *
 * Without `shared` every value lives in this hook (single view). With `shared`
 * the transform and the mode are projected from / written to the shared store,
 * which is what keeps the two panes of the compare view in lockstep.
 */
export function useZoomPan({
  displayWidth,
  displayHeight,
  referenceWidth,
  referenceHeight,
  orientation,
  resetKey,
  viewportRef,
  shared,
  fitScaleOverride,
}: UseZoomPanOptions): ZoomPan {
  const { rotation, mirrorX, mirrorY } = orientation;

  const geometry = useMemo<PaneGeometry>(
    () => ({ referenceWidth, referenceHeight, rotation, mirrorX, mirrorY }),
    [mirrorX, mirrorY, referenceHeight, referenceWidth, rotation],
  );

  const geometryRef = useRef(geometry);
  const controllerRef = useRef(shared);

  useLayoutEffect(() => {
    geometryRef.current = geometry;
    controllerRef.current = shared;
  }, [geometry, shared]);

  const [local, setLocal] = useState<{ transform: ScreenTransform; mode: ZoomMode }>({
    transform: { scale: 1, x: 0, y: 0 },
    mode: "fit",
  });
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [isPanning, setIsPanning] = useState(false);

  // A shared snapshot is projected into this pane once per change.
  const sharedTransform = useMemo(
    () => (shared ? toScreen(shared.snapshot, geometry) : null),
    [geometry, shared],
  );
  const transform = sharedTransform ?? local.transform;
  const mode: ZoomMode = shared ? shared.snapshot.mode : local.mode;

  // `scale` is always expressed in sensor pixels; a smaller preview has to be
  // scaled up by the ratio so swapping tiers never moves the picture.
  const displayRatio =
    displayWidth > 0 && referenceWidth > 0
      ? referenceWidth / displayWidth
      : displayHeight > 0 && referenceHeight > 0
        ? referenceHeight / displayHeight
        : 1;

  useLayoutEffect(() => {
    const element = viewportRef.current;
    if (!element) return undefined;

    const measure = () => {
      setViewport((previous: { width: number; height: number }) => {
        const width = element.clientWidth;
        const height = element.clientHeight;
        return previous.width === width && previous.height === height ? previous : { width, height };
      });
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [viewportRef]);

  const measuredFit = useMemo(() => {
    const { width, height } = effectiveSize(geometry);
    if (width <= 0 || height <= 0 || viewport.width <= 0 || viewport.height <= 0) return 1;
    return Math.min(viewport.width / width, viewport.height / height);
  }, [geometry, viewport.height, viewport.width]);

  const fitScale = fitScaleOverride ?? measuredFit;
  const minScale = Math.max(MIN_SCALE, fitScale * 0.25);

  /**
   * Single write path for both stores: every gesture resolves the new screen
   * transform *and* the new mode in one update, so the shared snapshot can
   * never observe a half applied change.
   */
  const updateView = useCallback(
    (
      compute: (
        current: ScreenTransform,
        currentMode: ZoomMode,
      ) => { transform: ScreenTransform; mode: ZoomMode } | null,
    ) => {
      const controller = controllerRef.current;
      if (controller) {
        controller.setSnapshot((current) => {
          const paneGeometry = geometryRef.current;
          const result = compute(toScreen(current, paneGeometry), current.mode);
          if (!result) return current;
          return { ...toSnapshot(result.transform, paneGeometry, result.mode), mode: result.mode };
        });
        return;
      }

      setLocal((current) => compute(current.transform, current.mode) ?? current);
    },
    [],
  );

  // A new photo always starts fitted to the window (compare mode passes a
  // stable key so navigating the right pane never resets the shared view).
  useEffect(() => {
    if (controllerRef.current) return;
    updateView((current) => ({ transform: current, mode: "fit" }));
  }, [resetKey, updateView]);

  // "fit" and "actual" are derived states: re-apply them when the layout changes.
  useEffect(() => {
    if (mode === "fit") {
      updateView(() => ({ transform: { scale: fitScale, x: 0, y: 0 }, mode: "fit" }));
    } else if (mode === "actual") {
      updateView(() => ({ transform: { scale: 1, x: 0, y: 0 }, mode: "actual" }));
    }
  }, [fitScale, mode, resetKey, updateView]);

  const applyScaleAt = useCallback(
    (resolveScale: (currentScale: number) => number, clientX: number, clientY: number) => {
      const element = viewportRef.current;
      if (!element) return;

      const rect = element.getBoundingClientRect();
      // Cursor position relative to the viewport centre.
      const screenX = clientX - rect.left - rect.width / 2;
      const screenY = clientY - rect.top - rect.height / 2;
      const radians = (rotation * Math.PI) / 180;
      const cos = Math.cos(radians);
      const sin = Math.sin(radians);

      updateView((current) => {
        const scale = clamp(resolveScale(current.scale), minScale, MAX_SCALE);
        if (Math.abs(scale - current.scale) < 1e-6) return null;

        // p = M * R(-rotation) * (screen - t) / scale
        const dx = screenX - current.x;
        const dy = screenY - current.y;
        const imageX = ((dx * cos + dy * sin) * mirrorX) / current.scale;
        const imageY = ((-dx * sin + dy * cos) * mirrorY) / current.scale;

        // t' = screen - scale' * R(rotation) * M * p
        const mirroredX = imageX * mirrorX * scale;
        const mirroredY = imageY * mirrorY * scale;

        return {
          transform: {
            scale,
            x: screenX - (mirroredX * cos - mirroredY * sin),
            y: screenY - (mirroredX * sin + mirroredY * cos),
          },
          mode: "free",
        };
      });
    },
    [mirrorX, mirrorY, minScale, rotation, updateView, viewportRef],
  );

  const toggleZoom = useCallback(() => {
    updateView((current, currentMode) => {
      const next: ZoomMode =
        currentMode === "fit"
          ? "actual"
          : currentMode === "actual"
            ? "fit"
            : // Coming from a free zoom level: snap to 100% unless we are already there.
              Math.abs(current.scale - 1) < 0.01
              ? "fit"
              : "actual";

      return { transform: current, mode: next };
    });
  }, [updateView]);

  // Pointer handlers need the latest translation without re-binding every frame.
  const transformRef = useRef(transform);
  useEffect(() => {
    transformRef.current = transform;
  }, [transform]);

  const panRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);

  const handlePointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;

    event.currentTarget.setPointerCapture(event.pointerId);
    panRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: transformRef.current.x,
      originY: transformRef.current.y,
    };
    setIsPanning(true);
  }, []);

  const handlePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const pan = panRef.current;
      if (!pan || pan.pointerId !== event.pointerId) return;

      const deltaX = event.clientX - pan.startX;
      const deltaY = event.clientY - pan.startY;
      if (deltaX === 0 && deltaY === 0) return;

      // Only a real drag leaves the derived "fit" / "actual" modes.
      updateView((current) => ({
        transform: { scale: current.scale, x: pan.originX + deltaX, y: pan.originY + deltaY },
        mode: "free",
      }));
    },
    [updateView],
  );

  const handlePointerUp = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (!panRef.current) return;

    panRef.current = null;
    setIsPanning(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }, []);

  const handleDoubleClick = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      toggleZoom();
    },
    [toggleZoom],
  );

  // `wheel` must be non-passive to be able to preventDefault the page scroll.
  useEffect(() => {
    const element = viewportRef.current;
    if (!element) return undefined;

    const handleWheel = (event: WheelEvent) => {
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientHeight : 1;
      const factor = Math.exp(-event.deltaY * unit * WHEEL_SENSITIVITY);
      applyScaleAt((currentScale) => currentScale * factor, event.clientX, event.clientY);
    };

    element.addEventListener("wheel", handleWheel, { passive: false });
    return () => element.removeEventListener("wheel", handleWheel);
  }, [applyScaleAt, viewportRef]);

  const transformStyle = useMemo(() => {
    const cssScale = transform.scale * displayRatio;
    const parts = [`translate3d(${transform.x}px, ${transform.y}px, 0)`, `scale(${cssScale})`];
    if (rotation !== 0) parts.push(`rotate(${rotation}deg)`);
    if (mirrorX !== 1 || mirrorY !== 1) parts.push(`scale(${mirrorX}, ${mirrorY})`);
    return parts.join(" ");
  }, [displayRatio, mirrorX, mirrorY, rotation, transform.x, transform.scale, transform.y]);

  return {
    scale: transform.scale,
    mode,
    percent: Math.round(transform.scale * 100),
    transformStyle,
    isPanning,
    toggleZoom,
    handlePointerDown,
    handlePointerMove,
    handlePointerUp,
    handleDoubleClick,
  };
}


