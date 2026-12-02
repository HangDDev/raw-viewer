import assert from "node:assert/strict";
import test from "node:test";

import { isRejectFolder, REJECT_FOLDER } from "./api.ts";

test("the reject folder name matches the Rust constant", () => {
  assert.equal(REJECT_FOLDER, "_Rejected");
});

test("isRejectFolder recognises the folder itself on both path flavours", () => {
  assert.equal(isRejectFolder("C:\\Users\\user\\Pictures\\_Rejected"), true);
  assert.equal(isRejectFolder("/home/user/Pictures/_Rejected"), true);
  assert.equal(isRejectFolder("_Rejected"), true);
});

test("isRejectFolder ignores trailing separators and casing", () => {
  assert.equal(isRejectFolder("C:\\Pictures\\_Rejected\\"), true);
  assert.equal(isRejectFolder("/home/user/Pictures/_rejected/"), true);
  assert.equal(isRejectFolder("D:/Shoots/2026/_REJECTED"), true);
});

test("isRejectFolder rejects ordinary folders", () => {
  assert.equal(isRejectFolder(null), false);
  assert.equal(isRejectFolder(""), false);
  assert.equal(isRejectFolder("C:\\Users\\user\\Pictures"), false);
  // A folder that merely starts with the same name is not a reject folder.
  assert.equal(isRejectFolder("C:\\Pictures\\_Rejected2"), false);
  // Sub folders of a reject folder may be rejected again.
  assert.equal(isRejectFolder("C:\\Pictures\\_Rejected\\keeper"), false);
});
