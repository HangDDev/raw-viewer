import assert from "node:assert/strict";
import test from "node:test";

import {
  SELECTED_FOLDER,
  SYSTEM_CHOICE,
  customChoice,
  detectedChoice,
  executableName,
  isLightroomTarget,
  parseStoredChoice,
  parseStoredScope,
  pickSendPaths,
  resolveChoice,
  restoreToast,
  sendToast,
} from "./editorChoice.ts";
import type { EditorChoice, PhotoEditor, PhotoEntry } from "./types.ts";

function photo(name: string, rating: number): PhotoEntry {
  return { path: `C:\\shoots\\${name}`, name, ext: "cr3", size: 1024, rating, label: null };
}

const LIGHTROOM: PhotoEditor = {
  id: "lightroom-classic",
  name: "Lightroom Classic",
  path: "C:\\Program Files\\Adobe\\Adobe Lightroom Classic\\Lightroom.exe",
};
const PHOTOSHOP: PhotoEditor = {
  id: "photoshop",
  name: "Photoshop",
  path: "C:\\Program Files\\Adobe\\Adobe Photoshop 2025\\Photoshop.exe",
};

test("parseStoredChoice keeps a valid detected choice", () => {
  const stored = JSON.stringify({ kind: "detected", id: "photoshop", name: "Photoshop", path: "C:\\P.exe" });
  assert.deepEqual(parseStoredChoice(stored), {
    kind: "detected",
    id: "photoshop",
    name: "Photoshop",
    path: "C:\\P.exe",
  });
});

test("parseStoredChoice rejects malformed values", () => {
  assert.equal(parseStoredChoice(null), null);
  assert.equal(parseStoredChoice(""), null);
  assert.equal(parseStoredChoice("not json"), null);
  assert.equal(parseStoredChoice("[]"), null);
  assert.equal(parseStoredChoice(JSON.stringify({ kind: "nonsense", name: "X", path: "C:\\x.exe" })), null);
  assert.equal(parseStoredChoice(JSON.stringify({ kind: "custom", name: "", path: "C:\\x.exe" })), null);
  assert.equal(parseStoredChoice(JSON.stringify({ kind: "custom", name: "X" })), null);
});

test("parseStoredChoice normalises the system default", () => {
  assert.deepEqual(parseStoredChoice(JSON.stringify({ kind: "system", name: "whatever", path: null })), SYSTEM_CHOICE);
});

test("resolveChoice prefers the remembered editor", () => {
  const stored: EditorChoice = detectedChoice(PHOTOSHOP);
  assert.deepEqual(resolveChoice(stored, [LIGHTROOM, PHOTOSHOP]), stored);
});

test("resolveChoice falls back when the editor was uninstalled", () => {
  const stored: EditorChoice = detectedChoice(PHOTOSHOP);
  assert.deepEqual(resolveChoice(stored, [LIGHTROOM]), detectedChoice(LIGHTROOM));
});

test("resolveChoice keeps an explicit custom program or system default", () => {
  const custom = customChoice("D:\\Tools\\Darktable.exe");
  assert.deepEqual(resolveChoice(custom, [LIGHTROOM]), custom);
  assert.deepEqual(resolveChoice(SYSTEM_CHOICE, [LIGHTROOM]), SYSTEM_CHOICE);
});

test("resolveChoice uses the first detection for a first run", () => {
  assert.deepEqual(resolveChoice(null, [LIGHTROOM, PHOTOSHOP]), detectedChoice(LIGHTROOM));
  assert.deepEqual(resolveChoice(null, []), SYSTEM_CHOICE);
  assert.deepEqual(resolveChoice(detectedChoice(PHOTOSHOP), []), SYSTEM_CHOICE);
});

test("executableName and customChoice read the file name", () => {
  assert.equal(executableName("C:\\Tools\\Affinity\\AffinityPhoto2.exe"), "AffinityPhoto2.exe");
  assert.equal(executableName("/opt/darktable/bin/darktable"), "darktable");
  assert.deepEqual(customChoice("/opt/darktable/bin/darktable"), {
    kind: "custom",
    id: null,
    name: "darktable",
    path: "/opt/darktable/bin/darktable",
  });
});

test("pickSendPaths covers the whole folder by default", () => {
  const list = [photo("a.cr3", 5), photo("b.cr3", 2), photo("c.cr3", 0)];

  assert.deepEqual(pickSendPaths(list, "C:\\shoots\\b.cr3", "all"), [
    "C:\\shoots\\a.cr3",
    "C:\\shoots\\b.cr3",
    "C:\\shoots\\c.cr3",
  ]);
  assert.deepEqual(pickSendPaths(list, "C:\\shoots\\b.cr3", "current"), ["C:\\shoots\\b.cr3"]);
  assert.deepEqual(pickSendPaths(list, null, "current"), []);
  assert.deepEqual(pickSendPaths([], null, "all"), []);
});

test("parseStoredScope defaults to the whole folder", () => {
  assert.equal(parseStoredScope(null), "all");
  assert.equal(parseStoredScope("current"), "current");
  assert.equal(parseStoredScope("all"), "all");
  assert.equal(parseStoredScope("keepers"), "all", "the pre-1.3 value maps onto the folder");
});

test("isLightroomTarget recognises Lightroom by id or executable name", () => {
  assert.equal(isLightroomTarget(detectedChoice(LIGHTROOM)), true);
  assert.equal(isLightroomTarget(detectedChoice(PHOTOSHOP)), false);
  assert.equal(isLightroomTarget(customChoice("D:\\Adobe\\Lightroom.exe")), true);
  assert.equal(isLightroomTarget(SYSTEM_CHOICE), false);
});

test("sendToast names the editor and the batch", () => {
  assert.equal(
    sendToast({ scope: "all", count: 12, editor: "Lightroom Classic" }),
    "已將 12 張照片傳送至 Lightroom Classic",
  );
  assert.equal(
    sendToast({ scope: "current", count: 1, editor: "Photoshop", firstName: "DSC_0001.ARW" }),
    "已將 DSC_0001.ARW 傳送至 Photoshop",
  );
});

test("sendToast explains the staged Lightroom hand-off", () => {
  assert.equal(
    sendToast({ scope: "all", count: 12, editor: "Lightroom Classic", staged: true }),
    `已將 12 張照片移到 ${SELECTED_FOLDER} 並在 Lightroom Classic 開啟`,
  );
  assert.equal(restoreToast(12), "已將 12 張照片還原回原資料夾");
});
