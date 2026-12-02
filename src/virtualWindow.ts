/**
 * Window maths for the virtualised filmstrip.
 *
 * Fixed item width means the visible range is an O(1) division instead of a
 * measurement pass over 2000 DOM nodes.
 */

export interface VirtualWindow {
  /** First rendered index (inclusive). */
  start: number;
  /** Last rendered index (inclusive); `-1` when there is nothing to render. */
  end: number;
}

export interface WindowOptions {
  scrollLeft: number;
  viewportWidth: number;
  itemWidth: number;
  count: number;
  overscan?: number;
}

export const DEFAULT_OVERSCAN = 4;

/** Indices that must be mounted for the current scroll position. */
export function computeWindow({ scrollLeft, viewportWidth, itemWidth, count, overscan = DEFAULT_OVERSCAN }: WindowOptions): VirtualWindow {
  if (count <= 0 || itemWidth <= 0 || viewportWidth <= 0) return { start: 0, end: -1 };

  const first = Math.floor(Math.max(0, scrollLeft) / itemWidth);
  const visible = Math.ceil(viewportWidth / itemWidth) + 1;

  const start = Math.max(0, first - overscan);
  const end = Math.min(count - 1, first + visible + overscan - 1);

  return { start, end };
}

/** Scroll offset that centres `index` in the viewport, clamped to the track. */
export function scrollLeftForCentered(index: number, viewportWidth: number, itemWidth: number, count: number): number {
  if (count <= 0 || itemWidth <= 0) return 0;

  const maxScroll = Math.max(0, count * itemWidth - Math.max(0, viewportWidth));
  const target = index * itemWidth + itemWidth / 2 - viewportWidth / 2;

  return Math.min(Math.max(0, target), maxScroll);
}

/** Number of items a window contains. */
export function windowSize(window: VirtualWindow): number {
  return window.end < window.start ? 0 : window.end - window.start + 1;
}
