/**
 * Pure helpers behind the "send to editor" button.
 *
 * Everything here is side-effect free so the choice logic, the keeper count and
 * the toast wording can be unit tested without Tauri.
 */

import type { EditorChoice, PhotoEditor, PhotoEntry, SendScope } from "./types";

/** Folder used to stage a Lightroom batch, symmetric to `_Rejected`. */
export const SELECTED_FOLDER = "_Selected";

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

/** True when the target is Lightroom Classic, which needs a staged folder. */
export function isLightroomTarget(choice: EditorChoice): boolean {
  if (choice.kind === "system" || !choice.path) return false;
  if (choice.kind === "detected") return choice.id === "lightroom-classic";
  return executableName(choice.path).toLowerCase() === "lightroom.exe";
}

/** Compact editor name for the toolbar split button (`Lightroom Classic` -> `LrC`). */
export function shortEditorName(choice: EditorChoice): string {
  if (choice.kind === "system") return "預設";
  if (choice.id === "lightroom-classic") return "LrC";
  if (choice.id === "photoshop") return "PS";
  if (choice.id === "capture-one") return "C1";
  if (choice.id === "dxo-photolab") return "DxO";

  const stem = choice.name.replace(/\.exe$/i, "").trim();
  if (stem.length <= 10) return stem || choice.name;
  return `${stem.slice(0, 9)}…`;
}

/** Explicit label on the main send button so the user never triggers a blind bulk move. */
export function sendButtonLabel(options: {
  scope: SendScope;
  total: number;
  filtered: number;
  choice: EditorChoice;
  busy: boolean;
  disabled: boolean;
}): string {
  if (options.busy) return "送修中…";
  if (options.disabled) return "送修";

  const target = shortEditorName(options.choice);
  if (options.scope === "current") return `送修此張 · ${target}`;
  const count = options.scope === "filtered" ? options.filtered : options.total;
  return `送修 ${count} 張 · ${target}`;
}

/** Stored scope; defaults to `"filtered"` so active filters are respected safely. */
export function parseStoredScope(raw: string | null): SendScope {
  if (raw === "current" || raw === "filtered" || raw === "all") return raw;
  return "filtered";
}

/** Paths covered by one send action. */
export function pickSendPaths(
  photos: PhotoEntry[],
  currentPath: string | null,
  scope: SendScope,
  visible: PhotoEntry[] = photos,
): string[] {
  if (scope === "current") return currentPath ? [currentPath] : [];
  if (scope === "filtered") return visible.map((photo) => photo.path);
  return photos.map((photo) => photo.path);
}

/** `已將 12 張照片傳送至 …` / `已將 A.CR3 移到 _Selected 並在 … 開啟`. */
export function sendToast(options: {
  scope: SendScope;
  count: number;
  editor: string;
  firstName?: string | null;
  staged?: boolean;
}): string {
  const batch = options.scope !== "current";
  const subject = batch ? `${options.count} 張照片` : (options.firstName ?? `${options.count} 張照片`);
  // Chinese needs no space after 張照片; a Latin file name reads better with one.
  const separator = batch ? "" : " ";
  const action = options.staged
    ? `移到 ${SELECTED_FOLDER} 並在 ${options.editor} 開啟`
    : `傳送至 ${options.editor}`;

  return `已將 ${subject}${separator}${action}`;
}

/** `已將 12 張照片還原回原資料夾`. */
export function restoreToast(count: number): string {
  return `已將 ${count} 張照片還原回原資料夾`;
}
