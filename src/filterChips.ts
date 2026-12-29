import { formatFilter, type FilterNode } from "./filterParser.ts";

/** Rating chips, in UI order (`0` = unrated). */
export const RATING_VALUES = [0, 1, 2, 3, 4, 5] as const;
/** Colour chips in UI order; `null` = unlabelled. Names are lower case. */
export const LABEL_VALUES: readonly (string | null)[] = [null, "red", "yellow", "green", "blue"];

export type ChipJoin = "and" | "or";

export interface ChipSelection {
  /** Selected ratings (subset of {@link RATING_VALUES}), OR-ed together. */
  ratings: number[];
  /** Selected colours (subset of {@link LABEL_VALUES}), OR-ed together. */
  labels: (string | null)[];
  /** How the rating group and the colour group are combined. */
  join: ChipJoin;
}

export const EMPTY_CHIPS: ChipSelection = { ratings: [], labels: [], join: "and" };

function groupOr(nodes: FilterNode[]): FilterNode {
  if (nodes.length === 1) return nodes[0];
  return { kind: "or", items: nodes };
}

/** Turns the chip selection into an AST (empty selection = everything). */
export function chipsToNode(chips: ChipSelection): FilterNode {
  const ratings: FilterNode[] = chips.ratings.map((value) => ({ kind: "rating", op: "=", value }));
  const labels: FilterNode[] = chips.labels.map((value) => ({ kind: "label", value }));

  if (ratings.length === 0 && labels.length === 0) return { kind: "all" };
  if (ratings.length === 0) return groupOr(labels);
  if (labels.length === 0) return groupOr(ratings);

  // OR flattens (a or b or c); AND needs the two groups parenthesised.
  if (chips.join === "or") return { kind: "or", items: [...ratings, ...labels] };

  return { kind: "and", items: [groupOr(ratings), groupOr(labels)] };
}

/** Canonical query text for the chip selection (empty string when unfiltered). */
export function chipsToQuery(chips: ChipSelection): string {
  if (chips.ratings.length === 0 && chips.labels.length === 0) return "";
  return formatFilter(chipsToNode(chips));
}

function ratingValues(node: FilterNode): number[] | null {
  if (node.kind === "rating" && node.op === "=") return [node.value];
  if (node.kind === "or") {
    const values: number[] = [];
    for (const item of node.items) {
      const single = ratingValues(item);
      if (!single) return null;
      values.push(...single);
    }
    return values;
  }
  return null;
}

function labelValues(node: FilterNode): (string | null)[] | null {
  if (node.kind === "label") return [node.value];
  if (node.kind === "or") {
    const values: (string | null)[] = [];
    for (const item of node.items) {
      const single = labelValues(item);
      if (!single) return null;
      values.push(...single);
    }
    return values;
  }
  return null;
}

function sortRatings(values: number[]): number[] {
  return [...new Set(values)].sort((left, right) => left - right);
}

function sortLabels(values: (string | null)[]): (string | null)[] {
  const unique = [...new Set(values)];
  return LABEL_VALUES.filter((value) => unique.includes(value)).concat(
    unique.filter((value) => !LABEL_VALUES.includes(value)),
  );
}

/**
 * Recognises chip-shaped expressions; anything else returns `null` so the UI can
 * switch to the free-form "custom expression" mode.
 *
 * Accepted shapes: `all`, a rating group, a label group, or an and/or of exactly
 * one rating group and one label group.
 */
export function nodeToChips(node: FilterNode): ChipSelection | null {
  if (node.kind === "all") return { ...EMPTY_CHIPS };

  const ratings = ratingValues(node);
  if (ratings) return { ratings: sortRatings(ratings), labels: [], join: "and" };

  const labels = labelValues(node);
  if (labels) return { ratings: [], labels: sortLabels(labels), join: "and" };

  if ((node.kind === "and" || node.kind === "or") && node.items.length >= 2) {
    const ratings: number[] = [];
    const labels: (string | null)[] = [];
    let ratingGroups = 0;
    let labelGroups = 0;

    for (const item of node.items) {
      const ratingGroup = ratingValues(item);
      if (ratingGroup) {
        ratingGroups += 1;
        // Under AND, multiple rating groups (e.g. `3 and 4 and red`) are
        // contradictory and cannot be faithfully represented by OR-ed chips.
        if (node.kind === "and" && ratingGroups > 1) return null;
        ratings.push(...ratingGroup);
        continue;
      }

      const labelGroup = labelValues(item);
      if (labelGroup) {
        labelGroups += 1;
        if (node.kind === "and" && labelGroups > 1) return null;
        labels.push(...labelGroup);
        continue;
      }

      return null;
    }

    if (ratings.length > 0 && labels.length > 0) {
      return { ratings: sortRatings(ratings), labels: sortLabels(labels), join: node.kind };
    }
  }

  return null;
}

/** Adds every value between `anchor` and `value` (inclusive) to the selection. */
function extendRange(order: readonly unknown[], selected: unknown[], anchor: unknown, value: unknown): unknown[] {
  const from = order.indexOf(anchor);
  const to = order.indexOf(value);
  if (from < 0 || to < 0) return [...selected, value];

  const start = Math.min(from, to);
  const end = Math.max(from, to);
  return [...selected, ...order.slice(start, end + 1)];
}

export function toggleRating(
  chips: ChipSelection,
  value: number,
  extend: boolean,
  anchor: number | null,
): ChipSelection {
  const selected = extend && anchor !== null
    ? extendRange(RATING_VALUES, chips.ratings, anchor, value)
    : chips.ratings.includes(value)
      ? chips.ratings.filter((item) => item !== value)
      : [...chips.ratings, value];

  return { ...chips, ratings: sortRatings(selected as number[]) };
}

export function toggleLabel(
  chips: ChipSelection,
  value: string | null,
  extend: boolean,
  anchor: string | null | undefined,
): ChipSelection {
  const selected = extend && anchor !== undefined
    ? extendRange(LABEL_VALUES, chips.labels, anchor, value)
    : chips.labels.includes(value)
      ? chips.labels.filter((item) => item !== value)
      : [...chips.labels, value];

  return { ...chips, labels: sortLabels(selected as (string | null)[]) };
}
