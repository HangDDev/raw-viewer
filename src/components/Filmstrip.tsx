import { useCallback, useEffect, useRef, useState } from "react";

import { getThumb } from "../imageCache";
import { useFilmstripThumbs } from "../hooks/useFilmstripThumbs";
import { orientationFromExif } from "../hooks/useZoomPan";
import type { PhotoEntry } from "../types";
import { computeWindow, scrollLeftForCentered } from "../virtualWindow";
import { labelColour } from "./ColorLabelPicker";

function thumbOrientationStyle(orientation: number): string | undefined {
  const { rotation, mirrorX, mirrorY } = orientationFromExif(orientation);
  if (rotation === 0 && mirrorX === 1 && mirrorY === 1) return undefined;
  const parts: string[] = [];
  if (rotation !== 0) parts.push(`rotate(${rotation}deg)`);
  if (mirrorX !== 1 || mirrorY !== 1) parts.push(`scale(${mirrorX}, ${mirrorY})`);
  return parts.join(" ");
}

interface FilmstripProps {
  photos: PhotoEntry[];
  index: number;
  onSelect: (index: number) => void;
  /** Bumped by the app when new thumbnails landed, so the strip re-renders. */
  onThumbsReady: () => void;
}

/** Thumbnail box + gap; the virtual window maths depend on it. */
const ITEM_WIDTH = 102;
const OVERSCAN = 4;
/** Pause auto-centring for this long after the user scrolls by hand. */
const USER_SCROLL_GRACE_MS = 600;

export function Filmstrip({ photos, index, onSelect, onThumbsReady }: FilmstripProps) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef(0);
  const userScrollUntil = useRef(0);

  const [scrollLeft, setScrollLeft] = useState(0);
  const [viewportWidth, setViewportWidth] = useState(0);

  const notifyThumbs = useCallback(() => onThumbsReady(), [onThumbsReady]);

  // Track the container width (window resize, filmstrip toggled on, ...).
  useEffect(() => {
    const element = scrollerRef.current;
    if (!element) return undefined;

    const measure = () => setViewportWidth(element.clientWidth);
    measure();

    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Scroll (rAF throttled) + mouse wheel mapped to horizontal scrolling.
  useEffect(() => {
    const element = scrollerRef.current;
    if (!element) return undefined;

    const handleScroll = () => {
      if (frameRef.current) return;
      frameRef.current = window.requestAnimationFrame(() => {
        frameRef.current = 0;
        setScrollLeft(element.scrollLeft);
      });
    };

    const handleWheel = (event: WheelEvent) => {
      if (event.deltaY === 0 || event.shiftKey) return;
      event.preventDefault();
      element.scrollLeft += event.deltaY + event.deltaX;
      userScrollUntil.current = performance.now() + USER_SCROLL_GRACE_MS;
    };

    element.addEventListener("scroll", handleScroll, { passive: true });
    element.addEventListener("wheel", handleWheel, { passive: false });

    return () => {
      element.removeEventListener("scroll", handleScroll);
      element.removeEventListener("wheel", handleWheel);
      if (frameRef.current) window.cancelAnimationFrame(frameRef.current);
    };
  }, []);

  // Keep the selected thumbnail centred, unless the user is scrolling.
  useEffect(() => {
    const element = scrollerRef.current;
    if (!element || viewportWidth === 0 || photos.length === 0) return;
    if (performance.now() < userScrollUntil.current) return;

    const target = scrollLeftForCentered(index, viewportWidth, ITEM_WIDTH, photos.length);
    const distance = Math.abs(target - element.scrollLeft);
    if (distance < 2) return;

    element.scrollTo({ left: target, behavior: distance > ITEM_WIDTH * 5 ? "auto" : "smooth" });
  }, [index, photos.length, viewportWidth]);

  const window_ = computeWindow({
    scrollLeft,
    viewportWidth,
    itemWidth: ITEM_WIDTH,
    count: photos.length,
    overscan: OVERSCAN,
  });

  useFilmstripThumbs(photos, window_.start, window_.end, notifyThumbs);

  const items = window_.end < window_.start ? [] : photos.slice(window_.start, window_.end + 1);

  return (
    <section className="filmstrip" aria-label="膠片條">
      <div className="filmstrip__scroller" ref={scrollerRef}>
        <div className="filmstrip__track" style={{ width: photos.length * ITEM_WIDTH }}>
          {items.map((photo, offset) => {
            const itemIndex = window_.start + offset;
            const thumb = getThumb(photo.path);
            const colour = labelColour(photo.label);
            const current = itemIndex === index;

            return (
              <button
                key={photo.path}
                type="button"
                className={`filmstrip__item${current ? " is-current" : ""}`}
                style={{ left: itemIndex * ITEM_WIDTH }}
                title={`${photo.name}${photo.rating > 0 ? ` · ${photo.rating}★` : ""}`}
                aria-current={current}
                onClick={() => onSelect(itemIndex)}
              >
                {thumb ? (
                  <img
                    className="filmstrip__thumb"
                    src={thumb.url}
                    alt={photo.name}
                    draggable={false}
                    style={{ transform: thumbOrientationStyle(thumb.orientation) }}
                  />
                ) : (
                  <span className="filmstrip__placeholder" />
                )}

                {photo.rating > 0 ? <span className="filmstrip__stars">{"★".repeat(photo.rating)}</span> : null}
                {colour ? <span className="filmstrip__label" style={{ backgroundColor: colour }} /> : null}
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
