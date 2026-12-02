/**
 * Pure helpers behind the "send to editor" button.
 *
 * Everything here is side-effect free so the choice logic, the keeper count and
 * the toast wording can be unit tested without Tauri.
 */

import type { EditorChoice, PhotoEditor, PhotoEntry, SendScope } from "./types";

/** Photos at or above this rating take part in a batch send. */
export const KEEPER_MIN_RATING = 4;

/** Target that hands the files to the operating system association. */
export const SYSTEM_CHOICE: EditorChoice = {
  kind: "system",
  id: null,
  name: "系統預設程式",
  path: null,
};

export function detectedChoice(editor: PhotoEditor): EditorChoice {
  return { kind: "detected", id: editor.id, name: editor.name, path: editor.path };
}

/** Name of the executable inside a path (`C:\Apps\Foo.exe` -> `Foo.exe`). */
export function executableName(path: string): string {
  const name = path.split(/[\\/]/).filter(Boolean).pop() ?? path;
  return name.trim() || path;
}

export function customChoice(path: string, name?: string): EditorChoice {
  return { kind: "custom", id: null, name: (name ?? executableName(path)).trim() || path, path };
}

/** Validates a value read from `localStorage`; anything odd becomes `null`. */
export function parseStoredChoice(raw: string | null): EditorChoice | null {
  if (!raw) return null;

  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!value || typeof value !== "object") return null;
  const candidate = value as Partial<EditorChoice>;
  if (candidate.kind !== "detected" && candidate.kind !== "custom" && candidate.kind !== "system") {
    return null;
  }
  if (typeof candidate.name !== "string" || candidate.name.length === 0) return null;
  if (candidate.kind === "system") return SYSTEM_CHOICE;
  if (typeof candidate.path !== "string" || candidate.path.length === 0) return null;

  return {
    kind: candidate.kind,
    id: typeof candidate.id === "string" && candidate.id.length > 0 ? candidate.id : null,
    name: candidate.name,
    path: candidate.path,
  };
}

/**
 * Re-validates a remembered choice against this run's detection result.
 *
 * An editor that has been uninstalled falls back to the first detection, and
 * with nothing detected at all everything ends up on the system default.
 */
export function resolveChoice(stored: EditorChoice | null, detected: PhotoEditor[]): EditorChoice {
  if (stored) {
    if (stored.kind === "system") return SYSTEM_CHOICE;
    if (stored.kind === "custom") return stored;
    if (stored.kind === "detected" && stored.id) {
      const match = detected.find((editor) => editor.id === stored.id);
      if (match) return detectedChoice(match);
    }
  }

  return detected.length > 0 ? detectedChoice(detected[0]) : SYSTEM_CHOICE;
}

/** How many photos of this list are rated as keepers. */
export function keeperCount(photos: PhotoEntry[], minRating = KEEPER_MIN_RATING): number {
  let count = 0;
  for (const photo of photos) {
    if (photo.rating >= minRating) count += 1;
  }
  return count;
}

/** Paths covered by one send action. */
export function pickSendPaths(
  photos: PhotoEntry[],
  currentPath: string | null,
  scope: SendScope,
  minRating = KEEPER_MIN_RATING,
): string[] {
  if (scope === "current") return currentPath ? [currentPath] : [];
  return photos.filter((photo) => photo.rating >= minRating).map((photo) => photo.path);
}

/** `已將 12 張精選照片傳送至 Lightroom Classic` / `已將 A.CR3 傳送至 …`. */
export function sendToast(options: {
  scope: SendScope;
  count: number;
  editor: string;
  firstName?: string | null;
}): string {
  if (options.scope === "keepers") {
    return `已將 ${options.count} 張精選照片傳送至 ${options.editor}`;
  }

  const subject = options.firstName ?? `${options.count} 張照片`;
  return `已將 ${subject} 傳送至 ${options.editor}`;
}
