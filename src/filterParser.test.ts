import assert from "node:assert/strict";
import test from "node:test";

import { FilterSyntaxError, evaluateFilter, formatFilter, parseFilter } from "./filterParser.ts";

interface Photo {
  rating: number;
  label: string | null;
}

const RED_FOUR: Photo = { rating: 4, label: "Red" };
const RED_THREE: Photo = { rating: 3, label: "Red" };
const RED_ONE: Photo = { rating: 1, label: "Red" };
const BLUE_THREE: Photo = { rating: 3, label: "Blue" };
const BLUE_FIVE: Photo = { rating: 5, label: "Blue" };
const YELLOW_FIVE: Photo = { rating: 5, label: "Yellow" };
const YELLOW_TWO: Photo = { rating: 2, label: "Yellow" };
const PLAIN_ONE: Photo = { rating: 1, label: null };
const PLAIN_ZERO: Photo = { rating: 0, label: null };

function matches(query: string, photo: Photo): boolean {
  return evaluateFilter(parseFilter(query), photo);
}

test("< 4 and red keeps only red photos below four stars", () => {
  assert.equal(matches("< 4 and red", RED_THREE), true);
  assert.equal(matches("< 4 and red", RED_FOUR), false, "four stars is not < 4");
  assert.equal(matches("< 4 and red", BLUE_THREE), false, "blue is not red");
});

test("> 2 and (blue or yellow) handles the nested group", () => {
  assert.equal(matches("> 2 and (blue or yellow)", BLUE_THREE), true);
  assert.equal(matches("> 2 and (blue or yellow)", YELLOW_FIVE), true);
  assert.equal(matches("> 2 and (blue or yellow)", YELLOW_TWO), false, "two stars fails > 2");
  assert.equal(matches("> 2 and (blue or yellow)", RED_FOUR), false, "red is outside the group");
});

test("= 1 or blue mixes a rating with a colour", () => {
  assert.equal(matches("= 1 or blue", PLAIN_ONE), true);
  assert.equal(matches("= 1 or blue", RED_ONE), true);
  assert.equal(matches("= 1 or blue", BLUE_FIVE), true);
  assert.equal(matches("= 1 or blue", YELLOW_TWO), false);
});

test("comparison operators and shorthands", () => {
  assert.equal(matches(">= 3", BLUE_THREE), true);
  assert.equal(matches("<= 1", PLAIN_ONE), true);
  assert.equal(matches("!= 0", PLAIN_ZERO), false);
  assert.equal(matches("= 0", PLAIN_ZERO), true);
  assert.equal(matches("unrated", PLAIN_ZERO), true);
  assert.equal(matches("rating > 2", RED_THREE), true);
  assert.equal(matches(">2", RED_THREE), true, "whitespace is optional");
  assert.equal(matches("3", BLUE_THREE), true, "bare number");
  assert.equal(matches("3★", BLUE_THREE), true, "star shorthand");
  assert.equal(matches("3 stars", BLUE_THREE), true);
});

test("colour words, label aliases and case insensitivity", () => {
  assert.equal(matches("RED", RED_FOUR), true);
  assert.equal(matches("label = red", RED_FOUR), true);
  assert.equal(matches("label:red", RED_FOUR), true);
  assert.equal(matches("color green", YELLOW_TWO), false);
  assert.equal(matches("unlabeled", PLAIN_ONE), true);
  assert.equal(matches("none", PLAIN_ZERO), true);
  assert.equal(
    matches("label = purple", { rating: 2, label: "Purple" }),
    true,
    "colours outside the four chips still parse",
  );
});

test("boolean aliases and negation", () => {
  assert.equal(matches("red && > 3", RED_FOUR), true);
  assert.equal(matches("blue || yellow", YELLOW_TWO), true);
  assert.equal(matches("!red", RED_FOUR), false);
  assert.equal(matches("not red and > 2", BLUE_THREE), true);
  assert.equal(matches("!(red or blue)", YELLOW_TWO), true);
});

test("precedence is NOT > AND > OR", () => {
  // Parsed as: red or (blue and > 3)
  assert.equal(matches("red or blue and > 3", BLUE_THREE), false);
  assert.equal(matches("red or blue and > 3", RED_THREE), true);
  assert.equal(matches("red or blue and > 3", BLUE_FIVE), true);
  assert.equal(matches("(red or blue) and > 3", BLUE_THREE), false, "3 is not > 3");
  assert.equal(matches("(red or blue) and > 2", BLUE_THREE), true);
});

test("deeply nested expressions", () => {
  const query = "((> 1 and blue) or (= 1 and red)) and not green";

  assert.equal(matches(query, BLUE_THREE), true);
  assert.equal(matches(query, RED_ONE), true);
  assert.equal(matches(query, { rating: 1, label: "Green" }), false);
  assert.equal(matches(query, { rating: 1, label: "Yellow" }), false);
});

test("an empty query matches everything", () => {
  assert.equal(matches("", PLAIN_ZERO), true);
  assert.equal(matches("   ", RED_FOUR), true);
  assert.deepEqual(parseFilter("all"), { kind: "all" });
});

test("syntax errors are typed and carry a position", () => {
  const cases = ["> 2 and", "(red", "> 9", "foo", "red blue", "=", "&"];

  for (const query of cases) {
    assert.throws(
      () => parseFilter(query),
      (error: unknown) => {
        assert.ok(error instanceof FilterSyntaxError, `${query} should raise FilterSyntaxError`);
        assert.equal(typeof error.position, "number");
        assert.ok(error.position >= 0 && error.position <= query.trim().length);
        assert.ok(error.message.length > 0);
        return true;
      },
      `query: ${query}`,
    );
  }

  // The offending token offset is reported, not a line/column guess.
  assert.throws(
    () => parseFilter("> 9"),
    (error: unknown) => error instanceof FilterSyntaxError && error.position === "> 9".indexOf("9"),
  );
});

test("formatFilter round-trips through parseFilter", () => {
  const queries = ["< 4 and red", "> 2 and (blue or yellow)", "= 1 or blue", "not (red or blue)", ">= 3"];

  for (const query of queries) {
    const formatted = formatFilter(parseFilter(query));
    assert.deepEqual(parseFilter(formatted), parseFilter(query), `${query} → ${formatted}`);
  }
});

test("Chinese aliases and full-width punctuation match English equivalents", () => {
  assert.equal(matches(">= 4 且 紅色", RED_FOUR), true);
  assert.equal(matches(">= 4 且 紅色", RED_THREE), false);
  assert.equal(matches("未評 或 無色", PLAIN_ONE), true);
  assert.equal(matches("未評 或 無色", PLAIN_ZERO), true);
  assert.equal(matches("未評 或 無色", RED_FOUR), false);
  assert.equal(matches("非 藍色", RED_FOUR), true);
  assert.equal(matches("非藍色", BLUE_THREE), false);
  assert.equal(matches("4星 且 紅", RED_FOUR), true);
  assert.equal(matches("星等 >= 3 且 顏色 = 藍", BLUE_THREE), true);
  assert.equal(matches("（＞＝ ３ 且 红色）或 黄色", RED_THREE), true);
  assert.equal(matches("（＞＝ ３ 且 红色）或 黄色", YELLOW_TWO), true);
  assert.equal(matches("（＞＝ ３ 且 红色）或 黄色", BLUE_FIVE), false);
  assert.deepEqual(parseFilter("全部"), { kind: "all" });
});
