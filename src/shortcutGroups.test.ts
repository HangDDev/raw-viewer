import assert from "node:assert/strict";
import test from "node:test";

import { SHORTCUT_GROUPS } from "./shortcutGroups.ts";

test("the cheat sheet keeps its four groups in order", () => {
  assert.deepEqual(
    SHORTCUT_GROUPS.map((group) => group.title),
    ["瀏覽與縮放", "篩選與評級", "專業檢視", "送修與介面"],
  );
});

test("every row has visible keys and a label", () => {
  for (const group of SHORTCUT_GROUPS) {
    assert.ok(group.items.length >= 2, `${group.title} needs at least two rows`);
    for (const item of group.items) {
      assert.ok(item.keys.trim().length > 0, `${group.title} has an empty key`);
      assert.ok(item.label.trim().length > 0, `${group.title} has an empty label`);
    }
  }
});

test("the newer features are documented", () => {
  const keys = SHORTCUT_GROUPS.flatMap((group) => group.items.map((item) => item.keys));
  for (const expected of ["P", "J", "R", "C", "I / H", "?", "送修 ▾"]) {
    assert.ok(keys.includes(expected), `${expected} is missing from the cheat sheet`);
  }
});

test("a row may list alternative keys with a slash", () => {
  const sidebar = SHORTCUT_GROUPS.flatMap((group) => group.items).find((item) =>
    item.keys.includes("I / H"),
  );
  assert.ok(sidebar, "the sidebar shortcut lists both keys");
  assert.match(sidebar.label, /側欄/);
});
