#!/usr/bin/env node
/**
 * Extracts the CHANGELOG section for the tag that is being released.
 *
 * `tauri-action@v1` has no `releaseBodyPath` input, so the workflow runs this
 * script first and feeds `${{ steps.release-notes.outputs.body }}` into
 * `releaseBody`. Keeping the parsing in plain Node (rather than awk/sed) makes
 * it identical on every runner and testable with `node:test`.
 */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const FALLBACK_NOTES = "Bug fixes and improvements.";

/** Must not appear inside the notes, or `$GITHUB_OUTPUT` would be truncated. */
const OUTPUT_DELIMITER = "RELEASE_NOTES_EOF";

/**
 * Returns the Markdown between `## [version]` and the next `## [` heading.
 *
 * The heading itself is dropped and surrounding blank lines are trimmed, so the
 * result can be used verbatim as a release body. Unknown versions return `""`
 * and the caller falls back to {@link FALLBACK_NOTES}.
 */
export function extractReleaseNotes(markdown, version) {
  if (typeof markdown !== "string" || !markdown || !version) return "";

  const lines = markdown.split(/\r?\n/);
  const heading = `## [${version}]`;
  const start = lines.findIndex((line) => line.startsWith(heading));
  if (start < 0) return "";

  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (lines[index].startsWith("## [")) {
      end = index;
      break;
    }
  }

  return lines.slice(start + 1, end).join("\n").trim();
}

/** Strips a stray delimiter line so the workflow output stays valid. */
export function sanitiseForOutput(notes) {
  return notes
    .split("\n")
    .filter((line) => line.trim() !== OUTPUT_DELIMITER)
    .join("\n");
}

function run() {
  const ref = process.env.GITHUB_REF_NAME ?? "";
  const version = ref.startsWith("v") ? ref.slice(1) : ref;
  const root = process.cwd();

  const changelog = readFileSync(join(root, "CHANGELOG.md"), "utf8");
  const extracted = extractReleaseNotes(changelog, version);
  const notes = sanitiseForOutput(extracted || FALLBACK_NOTES);

  // Kept on disk so the same text can patch an existing release locally.
  writeFileSync(join(root, "release_notes.md"), `${notes}\n`, "utf8");

  const outputFile = process.env.GITHUB_OUTPUT;
  if (outputFile) {
    appendFileSync(outputFile, `body<<${OUTPUT_DELIMITER}\n${notes}\n${OUTPUT_DELIMITER}\n`, "utf8");
  }

  const source = extracted ? `CHANGELOG.md [${version}]` : `fallback (no [${version}] section)`;
  console.log(`release notes for ${ref || "(no ref)"} from ${source}`);
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  run();
}
