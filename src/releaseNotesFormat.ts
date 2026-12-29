/**
 * Safe, zero-dependency Markdown subset parser for in-app release notes.
 *
 * Supports only headings (`###`), bullet lists (`- ` / `* `), paragraphs, and
 * inline `**bold**` / `` `code` `` spans — never emits raw HTML.
 */

export type InlineRun =
  | { kind: "text"; text: string }
  | { kind: "strong"; text: string }
  | { kind: "code"; text: string };

export type NotesBlock =
  | { kind: "heading"; text: string }
  | { kind: "list"; items: InlineRun[][] }
  | { kind: "paragraph"; runs: InlineRun[] };

/** Splits a single line into plain text, `**bold**`, and `` `code` `` runs. */
export function parseInline(text: string): InlineRun[] {
  const runs: InlineRun[] = [];
  const pattern = /(\*\*([^*]+)\*\*|`([^`]+)`)/g;
  let cursor = 0;

  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    if (start > cursor) {
      runs.push({ kind: "text", text: text.slice(cursor, start) });
    }
    if (match[2] !== undefined) {
      runs.push({ kind: "strong", text: match[2] });
    } else if (match[3] !== undefined) {
      runs.push({ kind: "code", text: match[3] });
    }
    cursor = start + match[0].length;
  }

  if (cursor < text.length) {
    runs.push({ kind: "text", text: text.slice(cursor) });
  }

  return runs.length > 0 ? runs : [{ kind: "text", text }];
}

/** Parses Markdown changelog notes into structured blocks for React rendering. */
export function parseReleaseNotes(markdown: string): NotesBlock[] {
  const blocks: NotesBlock[] = [];
  const lines = markdown.split(/\r?\n/);
  let currentList: InlineRun[][] | null = null;

  const flushList = () => {
    if (currentList && currentList.length > 0) {
      blocks.push({ kind: "list", items: currentList });
    }
    currentList = null;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flushList();
      continue;
    }

    const heading = /^#{1,4}\s+(.+)$/.exec(line);
    if (heading) {
      flushList();
      blocks.push({ kind: "heading", text: heading[1].trim() });
      continue;
    }

    const bullet = /^[-*]\s+(.+)$/.exec(line);
    if (bullet) {
      if (!currentList) currentList = [];
      currentList.push(parseInline(bullet[1].trim()));
      continue;
    }

    flushList();
    blocks.push({ kind: "paragraph", runs: parseInline(line) });
  }

  flushList();
  return blocks;
}
