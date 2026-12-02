import assert from "node:assert/strict";
import test from "node:test";

import {
  KEEPER_MIN_RATING,
  SYSTEM_CHOICE,
  customChoice,
  detectedChoice,
  executableName,
  keeperCount,
  parseStoredChoice,
  pickSendPaths,
  resolveChoice,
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

test("keepers start at four stars", () => {
  assert.equal(KEEPER_MIN_RATING, 4);
});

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

test("keeperCount only counts four stars and above", () => {
  const list = [photo("a.cr3", 5), photo("b.cr3", 4), photo("c.cr3", 3), photo("d.cr3", 0)];
  assert.equal(keeperCount(list), 2);
  assert.equal(keeperCount([]), 0);
});

test("pickSendPaths honours the scope", () => {
  const list = [photo("a.cr3", 5), photo("b.cr3", 4), photo("c.cr3", 2)];

  assert.deepEqual(pickSendPaths(list, "C:\\shoots\\c.cr3", "current"), ["C:\\shoots\\c.cr3"]);
  assert.deepEqual(pickSendPaths(list, null, "current"), []);
  assert.deepEqual(pickSendPaths(list, "C:\\shoots\\c.cr3", "keepers"), [
    "C:\\shoots\\a.cr3",
    "C:\\shoots\\b.cr3",
  ]);
  assert.deepEqual(pickSendPaths([photo("x.cr3", 1)], null, "keepers"), []);
});

test("sendToast names the editor and the batch", () => {
  assert.equal(
    sendToast({ scope: "keepers", count: 12, editor: "Lightroom Classic" }),
    "已將 12 張精選照片傳送至 Lightroom Classic",
  );
  assert.equal(
    sendToast({ scope: "current", count: 1, editor: "Photoshop", firstName: "DSC_0001.ARW" }),
    "已將 DSC_0001.ARW 傳送至 Photoshop",
  );
});
