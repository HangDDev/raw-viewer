import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";

import { LABEL_VALUES, RATING_VALUES, type ChipJoin } from "../filterChips";
import type { FilterState } from "../hooks/usePhotoLibrary";
import type { PhotoEntry } from "../types";
import { COLOR_LABELS } from "./ColorLabelPicker";

interface FilterBarProps {
  photos: PhotoEntry[];
  /** Number of photos that pass the current filter. */
  shown: number;
  filter: FilterState;
  hasActiveFilter: boolean;
  queryOpen: boolean;
  queryInputRef: RefObject<HTMLInputElement | null>;
  onToggleQuery: () => void;
  onCloseQuery: () => void;
  onReset: () => void;
  onToggleRating: (rating: number, extend: boolean) => void;
  onToggleLabel: (label: string | null, extend: boolean) => void;
  onJoinChange: (join: ChipJoin) => void;
  onQueryChange: (query: string) => void;
}

function ratingChipLabel(value: number): string {
  return value === 0 ? "未評" : `${value}★`;
}

function colourMeta(value: string | null): { colour: string | null; title: string } {
  if (value === null) return { colour: null, title: "無色" };

  const entry = COLOR_LABELS.find((item) => item.name.toLowerCase() === value);
  return { colour: entry?.colour ?? "#9f9fa6", title: entry?.title ?? value };
}

/**
 * One compact row: multi-select chips on the left (rating group OR, colour group
 * OR, conditional AND/OR between both groups when both are selected), with the
 * advanced boolean expression disclosed on demand via `進階 (/)`.
 */
export function FilterBar({
  photos,
  shown,
  filter,
  hasActiveFilter,
  queryOpen,
  queryInputRef,
  onToggleQuery,
  onCloseQuery,
  onReset,
  onToggleRating,
  onToggleLabel,
  onJoinChange,
  onQueryChange,
}: FilterBarProps) {
  const dimmed = filter.mode === "custom";
  const join = filter.chips.join;
  const bothGroupsActive = filter.chips.ratings.length > 0 && filter.chips.labels.length > 0;
  const showQuery = queryOpen || filter.mode === "custom" || Boolean(filter.error);

  const chipsRef = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState({ left: false, right: false });

  const syncOverflow = useCallback(() => {
    const element = chipsRef.current;
    if (!element) return;
    const left = element.scrollLeft > 1;
    const right = element.scrollLeft + element.clientWidth < element.scrollWidth - 1;
    setOverflow((previous) => (previous.left === left && previous.right === right ? previous : { left, right }));
  }, []);

  useEffect(() => {
    const element = chipsRef.current;
    if (!element) return undefined;

    syncOverflow();
    const observer = new ResizeObserver(syncOverflow);
    observer.observe(element);
    return () => observer.disconnect();
  }, [bothGroupsActive, hasActiveFilter, photos.length, showQuery, syncOverflow]);

  // Single O(N) pass over `photos` instead of 11 repeated scans per render.
  const counts = useMemo(() => {
    const ratings = new Map<number, number>();
    const labels = new Map<string | null, number>();

    for (const photo of photos) {
      ratings.set(photo.rating, (ratings.get(photo.rating) ?? 0) + 1);
      const labelKey = photo.label ? photo.label.toLowerCase() : null;
      labels.set(labelKey, (labels.get(labelKey) ?? 0) + 1);
    }

    return { ratings, labels };
  }, [photos]);

  const chipsClassName = [
    "filter-chips",
    overflow.left ? "has-overflow-left" : "",
    overflow.right ? "has-overflow-right" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className="filter-bar">
      <div
        ref={chipsRef}
        className={chipsClassName}
        onScroll={syncOverflow}
        onWheel={(event) => {
          const element = chipsRef.current;
          if (!element || event.deltaY === 0 || element.scrollWidth <= element.clientWidth) return;
          event.preventDefault();
          element.scrollLeft += event.deltaY;
        }}
      >
        <span className="filter-group">星等</span>

        {RATING_VALUES.map((value) => {
          const active = filter.chips.ratings.includes(value);
          const count = counts.ratings.get(value) ?? 0;
          return (
            <button
              key={value}
              type="button"
              className={`chip${active ? " is-active" : ""}${dimmed ? " is-dimmed" : ""}`}
              aria-pressed={active}
              title={`${ratingChipLabel(value)}（Shift+點擊可連選範圍）`}
              onClick={(event) => onToggleRating(value, event.shiftKey)}
            >
              {ratingChipLabel(value)}
              <span className="chip__count">{count}</span>
            </button>
          );
        })}

        {bothGroupsActive ? (
          <button
            type="button"
            className={`filter-join filter-join--${join}`}
            title="切換星等群組與顏色群組之間的關係（組內一律為 OR）"
            onClick={() => onJoinChange(join === "and" ? "or" : "and")}
          >
            {join === "and" ? "且 AND" : "或 OR"}
          </button>
        ) : (
          <span className="filter-sep" aria-hidden="true" />
        )}

        <span className="filter-group">顏色</span>

        {LABEL_VALUES.map((value) => {
          const active = filter.chips.labels.includes(value);
          const meta = colourMeta(value);
          const count = counts.labels.get(value) ?? 0;
          return (
            <button
              key={value ?? "none"}
              type="button"
              className={`chip chip--colour${active ? " is-active" : ""}${dimmed ? " is-dimmed" : ""}`}
              aria-pressed={active}
              aria-label={`${meta.title}（${count} 張）`}
              title={`${meta.title}（Shift+點擊可連選範圍）`}
              onClick={(event) => onToggleLabel(value, event.shiftKey)}
            >
              <span
                className={`chip__dot${meta.colour === null ? " chip__dot--none" : ""}`}
                style={meta.colour ? { backgroundColor: meta.colour } : undefined}
                aria-hidden="true"
              />
              {value === null ? "無色" : null}
              <span className="chip__count">{count}</span>
            </button>
          );
        })}
      </div>

      <span className="filter-spacer" />

      {showQuery ? (
        <input
          ref={queryInputRef}
          className={`filter-query${filter.error ? " is-invalid" : ""}${filter.mode === "custom" ? " is-custom" : ""}`}
          value={filter.query}
          spellCheck={false}
          aria-label="篩選條件表達式"
          aria-invalid={Boolean(filter.error)}
          aria-describedby={filter.error ? "filter-query-error" : undefined}
          placeholder="例：>= 4 且 紅色、> 2 and (blue or yellow)"
          onChange={(event) => onQueryChange(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              onQueryChange("");
              onCloseQuery();
              event.currentTarget.blur();
            }
          }}
        />
      ) : null}

      {filter.error ? (
        <span id="filter-query-error" className="filter-error" role="alert" title={filter.error}>
          {filter.error}
        </span>
      ) : filter.mode === "custom" ? (
        <span className="filter-mode filter-mode--custom">自訂</span>
      ) : null}

      <button
        type="button"
        className={`filter-action${showQuery ? " is-on" : ""}`}
        aria-expanded={showQuery}
        title={showQuery ? "收合進階條件表達式" : "展開進階條件表達式 (/)"}
        onClick={onToggleQuery}
      >
        進階 (/)
      </button>

      {hasActiveFilter ? (
        <button
          type="button"
          className="filter-action filter-action--clear"
          title="清除目前篩選條件 (Esc)"
          onClick={onReset}
        >
          清除篩選
        </button>
      ) : null}

      <span className="filter-shown">
        顯示 {shown} / {photos.length}
      </span>
    </div>
  );
}
