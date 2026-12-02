import { LABEL_VALUES, RATING_VALUES, type ChipJoin } from "../filterChips";
import type { FilterState } from "../hooks/usePhotoLibrary";
import type { PhotoEntry } from "../types";
import { COLOR_LABELS } from "./ColorLabelPicker";

interface FilterBarProps {
  photos: PhotoEntry[];
  /** Number of photos that pass the current filter. */
  shown: number;
  filter: FilterState;
  onToggleRating: (rating: number, extend: boolean) => void;
  onToggleLabel: (label: string | null, extend: boolean) => void;
  onJoinChange: (join: ChipJoin) => void;
  onQueryChange: (query: string) => void;
}

function ratingChipLabel(value: number): string {
  return value === 0 ? "未評" : `${value}★`;
}

function colourMeta(value: string | null): { colour: string; title: string } {
  if (value === null) return { colour: "#6b6b6e", title: "無色" };

  const entry = COLOR_LABELS.find((item) => item.name.toLowerCase() === value);
  return { colour: entry?.colour ?? "#8a8a8a", title: entry?.title ?? value };
}

function countRating(photos: PhotoEntry[], value: number): number {
  let total = 0;
  for (const photo of photos) if (photo.rating === value) total += 1;
  return total;
}

function countLabel(photos: PhotoEntry[], value: string | null): number {
  let total = 0;
  for (const photo of photos) {
    if (value === null ? photo.label === null : photo.label !== null && photo.label.toLowerCase() === value) {
      total += 1;
    }
  }
  return total;
}

/**
 * One compact row: multi-select chips on the left (rating group OR, colour group
 * OR, AND/OR between the groups) and the boolean expression box on the right.
 */
export function FilterBar({
  photos,
  shown,
  filter,
  onToggleRating,
  onToggleLabel,
  onJoinChange,
  onQueryChange,
}: FilterBarProps) {
  const dimmed = filter.mode === "custom";
  const join = filter.chips.join;

  return (
    <div className="filter-bar">
      <div className="filter-chips">
        <span className="filter-group">星等</span>

        {RATING_VALUES.map((value) => {
          const active = filter.chips.ratings.includes(value);
          return (
            <button
              key={value}
              type="button"
              className={`chip${active ? " is-active" : ""}${dimmed ? " is-dimmed" : ""}`}
              title={`${ratingChipLabel(value)}（Shift+點擊可連選範圍）`}
              onClick={(event) => onToggleRating(value, event.shiftKey)}
            >
              {ratingChipLabel(value)}
              <span className="chip__count">{countRating(photos, value)}</span>
            </button>
          );
        })}

        <button
          type="button"
          className={`filter-join filter-join--${join}`}
          title="星等群組與顏色群組之間的關係（組內一律為 OR）"
          onClick={() => onJoinChange(join === "and" ? "or" : "and")}
        >
          {join === "and" ? "且 AND" : "或 OR"}
        </button>

        <span className="filter-group">顏色</span>

        {LABEL_VALUES.map((value) => {
          const active = filter.chips.labels.includes(value);
          const meta = colourMeta(value);
          return (
            <button
              key={value ?? "none"}
              type="button"
              className={`chip chip--colour${active ? " is-active" : ""}${dimmed ? " is-dimmed" : ""}`}
              title={`${meta.title}（Shift+點擊可連選範圍）`}
              onClick={(event) => onToggleLabel(value, event.shiftKey)}
            >
              <span className="chip__dot" style={{ backgroundColor: meta.colour }} />
              {value === null ? "無色" : null}
              <span className="chip__count">{countLabel(photos, value)}</span>
            </button>
          );
        })}
      </div>

      <input
        className={`filter-query${filter.error ? " is-invalid" : ""}${filter.mode === "custom" ? " is-custom" : ""}`}
        value={filter.query}
        spellCheck={false}
        placeholder="表達式：< 4 and red、> 2 and (blue or yellow)"
        onChange={(event) => onQueryChange(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onQueryChange("");
            event.currentTarget.blur();
          }
        }}
      />

      <span
        className={`filter-mode filter-mode--${filter.error ? "invalid" : filter.mode}`}
        title={filter.error ?? undefined}
      >
        {filter.error ? "語法錯誤" : filter.mode === "custom" ? "自訂表達式" : "芯片模式"}
      </span>

      {filter.error ? (
        <span className="filter-error" title={filter.error}>
          {filter.error}
        </span>
      ) : null}

      <span className="filter-shown">
        顯示 {shown} / {photos.length}
      </span>
    </div>
  );
}
