import type { ZoomMode } from "./hooks/useZoomPan.ts";

/**
 * Shared view state for split-view comparison.
 *
 * `scale` is the absolute sensor-pixel magnification, so 100% means real 1:1 on
 * both panes. The pan is stored normalised (`nx`/`ny` = the image point sitting
 * at the viewport centre, as a fraction of the effective sensor size) so two
 * photos of different sizes keep the same *relative* framing instead of the
 * same screen offset.
 */
export interface ZoomSnapshot {
  scale: number;
  nx: number;
  ny: number;
  mode: ZoomMode;
}

/** Everything needed to project a snapshot into one pane. */
export interface PaneGeometry {
  referenceWidth: number;
  referenceHeight: number;
  rotation: number;
  mirrorX: 1 | -1;
  mirrorY: 1 | -1;
}

/** The screen-space transform the CSS pipeline expects. */
export interface ScreenTransform {
  scale: number;
  x: number;
  y: number;
}

export const IDENTITY_SNAPSHOT: ZoomSnapshot = { scale: 1, nx: 0, ny: 0, mode: "fit" };

/** Rotated images swap their on-screen footprint. */
export function effectiveSize(geometry: PaneGeometry): { width: number; height: number } {
  const swapped = ((geometry.rotation % 180) + 180) % 180 !== 0;
  return swapped
    ? { width: geometry.referenceHeight, height: geometry.referenceWidth }
    : { width: geometry.referenceWidth, height: geometry.referenceHeight };
}

/**
 * Snapshot -> screen: `t = -s * R(r) * M * p_centre`.
 *
 * With identical geometry this is the identity mapping of the pane that wrote
 * the snapshot, which is what makes same-size comparisons pixel exact.
 */
/** Keeps `-0` out of the output so comparisons and CSS strings stay clean. */
function zeroSafe(value: number): number {
  return value === 0 ? 0 : value;
}

export function toScreen(snapshot: ZoomSnapshot, geometry: PaneGeometry): ScreenTransform {
  const { width, height } = effectiveSize(geometry);
  const radians = (geometry.rotation * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);

  const imageX = width > 0 ? snapshot.nx * width * geometry.mirrorX : 0;
  const imageY = height > 0 ? snapshot.ny * height * geometry.mirrorY : 0;

  return {
    scale: snapshot.scale,
    x: zeroSafe(-snapshot.scale * (imageX * cos - imageY * sin)),
    y: zeroSafe(-snapshot.scale * (imageX * sin + imageY * cos)),
  };
}

/**
 * Screen -> snapshot: the exact inverse of {@link toScreen}.
 *
 * `transform.x/y` is the offset of the image centre from the viewport centre,
 * so `-t / s` is the image point that currently sits at the viewport centre.
 */
export function toSnapshot(
  transform: ScreenTransform,
  geometry: PaneGeometry,
  mode: ZoomMode,
): ZoomSnapshot {
  const { width, height } = effectiveSize(geometry);
  const scale = transform.scale > 0 ? transform.scale : 1;
  const radians = (geometry.rotation * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);

  const dx = -transform.x / scale;
  const dy = -transform.y / scale;

  const imageX = (dx * cos + dy * sin) * geometry.mirrorX;
  const imageY = (-dx * sin + dy * cos) * geometry.mirrorY;

  return {
    scale,
    nx: width > 0 ? zeroSafe(imageX / width) : 0,
    ny: height > 0 ? zeroSafe(imageY / height) : 0,
    mode,
  };
}

/** Fit scale of one pane; 1 until the layout / geometry is known. */
export function fitScaleFor(viewportWidth: number, viewportHeight: number, geometry: PaneGeometry): number {
  const { width, height } = effectiveSize(geometry);
  if (width <= 0 || height <= 0 || viewportWidth <= 0 || viewportHeight <= 0) return 1;
  return Math.min(viewportWidth / width, viewportHeight / height);
}
