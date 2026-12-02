import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, RefObject } from "react";

export type ZoomMode = "fit" | "actual" | "free";

/** EXIF orientation mapped onto a CSS transform pipeline. */
export interface Orientation {
  /** Clockwise rotation in degrees. */
  rotation: number;
  mirrorX: 1 | -1;
  mirrorY: 1 | -1;
}

interface UseZoomPanOptions {
  /** Natural size of the image that is currently rendered (preview or full). */
  displayWidth: number;
  displayHeight: number;
  /** Sensor dimensions: fit and 100% are always expressed in this space. */
  referenceWidth: number;
  referenceHeight: number;
  orientation: Orientation;
  /** Changing this key resets the view back to "fit". */
  resetKey: string;
  viewportRef: RefObject<HTMLDivElement | null>;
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
 */
export function useZoomPan({
  displayWidth,
  displayHeight,
  referenceWidth,
  referenceHeight,
  orientation,
  resetKey,
  viewportRef,
}: UseZoomPanOptions): ZoomPan {
  const { rotation, mirrorX, mirrorY } = orientation;

  const [mode, setMode] = useState<ZoomMode>("fit");
  const [transform, setTransform] = useState({ scale: 1, x: 0, y: 0 });
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [isPanning, setIsPanning] = useState(false);

  // Rotated images swap their on-screen footprint.
  const swapped = ((rotation % 180) + 180) % 180 !== 0;
  const effectiveWidth = swapped ? referenceHeight : referenceWidth;
  const effectiveHeight = swapped ? referenceWidth : referenceHeight;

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

  const fitScale = useMemo(() => {
    if (effectiveWidth <= 0 || effectiveHeight <= 0 || viewport.width <= 0 || viewport.height <= 0) {
      return 1;
    }
    return Math.min(viewport.width / effectiveWidth, viewport.height / effectiveHeight);
  }, [effectiveHeight, effectiveWidth, viewport.height, viewport.width]);

  const minScale = Math.max(MIN_SCALE, fitScale * 0.25);

  // A new photo always starts fitted to the window.
  useEffect(() => {
    setMode("fit");
  }, [resetKey]);

  // "fit" and "actual" are derived states: re-apply them when the layout changes.
  useEffect(() => {
    if (mode === "fit") {
      setTransform({ scale: fitScale, x: 0, y: 0 });
    } else if (mode === "actual") {
      setTransform({ scale: 1, x: 0, y: 0 });
    }
  }, [fitScale, mode, resetKey]);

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

      setMode("free");
      setTransform((current: { scale: number; x: number; y: number }) => {
        const scale = clamp(resolveScale(current.scale), minScale, MAX_SCALE);
        if (Math.abs(scale - current.scale) < 1e-6) return current;

        // p = M * R(-rotation) * (screen - t) / scale
        const dx = screenX - current.x;
        const dy = screenY - current.y;
        const imageX = ((dx * cos + dy * sin) * mirrorX) / current.scale;
        const imageY = ((-dx * sin + dy * cos) * mirrorY) / current.scale;

        // t' = screen - scale' * R(rotation) * M * p
        const mirroredX = imageX * mirrorX * scale;
        const mirroredY = imageY * mirrorY * scale;

        return {
          scale,
          x: screenX - (mirroredX * cos - mirroredY * sin),
          y: screenY - (mirroredX * sin + mirroredY * cos),
        };
      });
    },
    [mirrorX, mirrorY, minScale, rotation, viewportRef],
  );

  const toggleZoom = useCallback(() => {
    setMode((current) => {
      if (current === "fit") return "actual";
      if (current === "actual") return "fit";
      // Coming from a free zoom level: snap to 100% unless we are already there.
      return Math.abs(transform.scale - 1) < 0.01 ? "fit" : "actual";
    });
  }, [transform.scale]);

  // Pointer handlers need the latest translation without re-binding every frame.
  const transformRef = useRef(transform);
  useEffect(() => {
    transformRef.current = transform;
  }, [transform]);

  const panRef = useRef<{ pointerId: number; startX: number; startY: number; originX: number; originY: number } | null>(
    null,
  );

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

  const handlePointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const pan = panRef.current;
    if (!pan || pan.pointerId !== event.pointerId) return;

    const deltaX = event.clientX - pan.startX;
    const deltaY = event.clientY - pan.startY;
    if (deltaX === 0 && deltaY === 0) return;

    // Only a real drag leaves the derived "fit" / "actual" modes.
    setMode((current) => (current === "free" ? current : "free"));
    setTransform((current: { scale: number; x: number; y: number }) => ({
      scale: current.scale,
      x: pan.originX + deltaX,
      y: pan.originY + deltaY,
    }));
  }, []);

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
