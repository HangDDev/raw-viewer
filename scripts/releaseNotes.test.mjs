import assert from "node:assert/strict";
import test from "node:test";

import { FALLBACK_NOTES, extractReleaseNotes, sanitiseForOutput } from "../.github/scripts/release-notes.mjs";

const CHANGELOG = `# Changelog

Intro paragraph that must never be part of a release body.

## [1.1.1] - 2026-12-02

### Added
- version badge

## [1.1.0] - 2026-12-02

### Added
- focus peaking

## [1.0.1] - 2026-11-xx

- updater
`;

test("extracts exactly the requested section", () => {
  const notes = extractReleaseNotes(CHANGELOG, "1.1.0");

  assert.match(notes, /focus peaking/);
  assert.doesNotMatch(notes, /version badge/, "the next section must not leak in");
  assert.doesNotMatch(notes, /updater/, "older sections must not leak in");
  assert.equal(notes.startsWith("## ["), false, "the heading itself is dropped");
});

test("trims the surrounding blank lines", () => {
  assert.equal(extractReleaseNotes(CHANGELOG, "1.1.1"), "### Added\n- version badge");
});

test("handles CRLF files and the last section", () => {
  const crlf = CHANGELOG.replace(/\n/g, "\r\n");
  assert.match(extractReleaseNotes(crlf, "1.0.1"), /updater/);
});

test("returns an empty string for unknown or missing input", () => {
  assert.equal(extractReleaseNotes(CHANGELOG, "9.9.9"), "");
  assert.equal(extractReleaseNotes(CHANGELOG, ""), "");
  assert.equal(extractReleaseNotes("", "1.1.0"), "");
  assert.equal(extractReleaseNotes(undefined, "1.1.0"), "");
});

test("the fallback text is what the workflow advertises", () => {
  assert.equal(FALLBACK_NOTES, "Bug fixes and improvements.");
});

test("sanitiseForOutput drops a stray heredoc delimiter", () => {
  const notes = "### Added\nRELEASE_NOTES_EOF\n- item";
  assert.equal(sanitiseForOutput(notes), "### Added\n- item");
});
