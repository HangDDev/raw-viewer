import assert from "node:assert/strict";
import test from "node:test";

import { evaluateFilter, parseFilter } from "./filterParser.ts";
import {
  EMPTY_CHIPS,
  chipsToNode,
  chipsToQuery,
  nodeToChips,
  toggleLabel,
  toggleRating,
  type ChipSelection,
} from "./filterChips.ts";

const RED_THREE = { rating: 3, label: "Red" };
const BLUE_FIVE = { rating: 5, label: "Blue" };

test("rating chips OR together", () => {
  const chips: ChipSelection = { ratings: [1, 5], labels: [], join: "and" };
  const node = chipsToNode(chips);

  assert.equal(chipsToQuery(chips), "= 1 or = 5");
  assert.equal(evaluateFilter(node, { rating: 1, label: null }), true);
  assert.equal(evaluateFilter(node, { rating: 2, label: null }), false);
});

test("colour chips OR together and the join combines both groups", () => {
  const andChips: ChipSelection = { ratings: [3, 4], labels: ["red"], join: "and" };
  assert.equal(chipsToQuery(andChips), "(= 3 or = 4) and red");
  assert.equal(evaluateFilter(chipsToNode(andChips), RED_THREE), true);
  assert.equal(evaluateFilter(chipsToNode(andChips), BLUE_FIVE), false);

  const orChips: ChipSelection = { ratings: [3], labels: ["red", "blue"], join: "or" };
  assert.equal(chipsToQuery(orChips), "= 3 or red or blue");
  assert.equal(evaluateFilter(chipsToNode(orChips), BLUE_FIVE), true);
});

test("empty chips mean everything", () => {
  assert.equal(chipsToQuery(EMPTY_CHIPS), "");
  assert.deepEqual(chipsToNode(EMPTY_CHIPS), { kind: "all" });
});

test("nodeToChips recognises chip-shaped expressions", () => {
  assert.deepEqual(nodeToChips(parseFilter("= 3 or = 5")), { ratings: [3, 5], labels: [], join: "and" });
  assert.deepEqual(nodeToChips(parseFilter("red or blue")), { ratings: [], labels: ["red", "blue"], join: "and" });
  assert.deepEqual(nodeToChips(parseFilter("= 1 or blue")), { ratings: [1], labels: ["blue"], join: "or" });
  assert.deepEqual(nodeToChips(parseFilter("(= 3 or = 5) and (red or blue)")), {
    ratings: [3, 5],
    labels: ["red", "blue"],
    join: "and",
  });
  assert.deepEqual(nodeToChips(parseFilter("unlabeled")), { ratings: [], labels: [null], join: "and" });
});

test("non chip-shaped expressions are reported as custom", () => {
  assert.equal(nodeToChips(parseFilter("< 4 and red")), null);
  assert.equal(nodeToChips(parseFilter(">= 3 and <= 5")), null);
  assert.equal(nodeToChips(parseFilter("not red")), null);
  assert.equal(nodeToChips(parseFilter("red and blue")), null);
  assert.equal(nodeToChips(parseFilter("3 and 4 and red")), null);
  assert.equal(nodeToChips(parseFilter("3 and red and blue")), null);
  assert.equal(nodeToChips(parseFilter("> 2 and (blue or yellow)")), null);
});

test("chips survive a query round-trip", () => {
  const cases: ChipSelection[] = [
    { ratings: [], labels: ["red"], join: "and" },
    { ratings: [0, 1, 2, 3, 4, 5], labels: [], join: "and" },
    { ratings: [2], labels: [null], join: "or" },
    { ratings: [3, 4, 5], labels: ["red", "yellow", "green", "blue"], join: "and" },
  ];

  for (const chips of cases) {
    const query = chipsToQuery(chips);
    const restored = nodeToChips(parseFilter(query));

    assert.deepEqual(restored, chips, `${query} → ${JSON.stringify(restored)}`);
  }
});

test("toggleRating toggles single chips and shifts a range", () => {
  const three = toggleRating(EMPTY_CHIPS, 3, false, null);
  assert.deepEqual(three.ratings, [3]);

  const range = toggleRating(three, 5, true, 3);
  assert.deepEqual(range.ratings, [3, 4, 5], "shift extends 3..5");

  const widened = toggleRating(range, 1, true, 5);
  assert.deepEqual(widened.ratings, [1, 2, 3, 4, 5], "shift from 5 down to 1 adds 1..2");

  const removed = toggleRating(widened, 3, false, null);
  assert.deepEqual(removed.ratings, [1, 2, 4, 5], "plain click toggles a single chip off");
});

test("toggleLabel keeps the canonical colour order and supports shift", () => {
  const red = toggleLabel(EMPTY_CHIPS, "red", false, null);
  assert.deepEqual(red.labels, ["red"]);

  const range = toggleLabel(red, "blue", true, "red");
  assert.deepEqual(range.labels, ["red", "yellow", "green", "blue"], "shift from red to blue");

  const withNone = toggleLabel(range, null, false, null);
  assert.deepEqual(withNone.labels, [null, "red", "yellow", "green", "blue"]);
});
