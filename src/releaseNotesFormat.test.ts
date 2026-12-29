import assert from "node:assert/strict";
import test from "node:test";

import { parseInline, parseReleaseNotes } from "./releaseNotesFormat.ts";

test("parseInline splits bold, inline code, and plain text safely", () => {
  assert.deepEqual(parseInline("按 `R` 鍵開啟 **真 RAW** 直方圖"), [
    { kind: "text", text: "按 " },
    { kind: "code", text: "R" },
    { kind: "text", text: " 鍵開啟 " },
    { kind: "strong", text: "真 RAW" },
    { kind: "text", text: " 直方圖" },
  ]);
});

test("parseReleaseNotes turns changelog sections into headings, lists, and paragraphs", () => {
  const markdown = [
    "### 問題修正",
    "",
    "- **直拍修正**：不再轉錯方向。",
    "- 保護 `_Selected` 檔案。",
    "",
    "一般補充說明。",
  ].join("\n");

  const blocks = parseReleaseNotes(markdown);
  assert.equal(blocks.length, 3);
  assert.deepEqual(blocks[0], { kind: "heading", text: "問題修正" });
  assert.equal(blocks[1].kind, "list");
  if (blocks[1].kind === "list") {
    assert.equal(blocks[1].items.length, 2);
    assert.deepEqual(blocks[1].items[0][0], { kind: "strong", text: "直拍修正" });
  }
  assert.deepEqual(blocks[2], { kind: "paragraph", runs: [{ kind: "text", text: "一般補充說明。" }] });
});
