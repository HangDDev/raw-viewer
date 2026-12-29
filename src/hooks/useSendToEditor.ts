import { useCallback, useEffect, useRef, useState } from "react";

import {
  countSelectedPhotos,
  detectPhotoEditors,
  openInEditor,
  pickCustomEditor,
  restoreSelectedPhotos,
} from "../api";
import { clearImageCache } from "../imageCache";
import {
  SYSTEM_CHOICE,
  customChoice,
  isLightroomTarget,
  parseStoredChoice,
  parseStoredScope,
  pickSendPaths,
  resolveChoice,
  restoreToast,
  sendToast,
} from "../editorChoice";
import type { Notice } from "./usePhotoLibrary";
import type { EditorChoice, PhotoEditor, PhotoEntry, SendScope } from "../types";

const CHOICE_KEY = "raw-viewer.editor-choice";
const SCOPE_KEY = "raw-viewer.send-scope";

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function readRaw(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeRaw(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* private mode: the choice simply does not survive the session */
  }
}

export interface SendToEditor {
  /** Editors detected on this machine (empty off Windows or without any). */
  editors: PhotoEditor[];
  /** Remembered target, already validated against the detection result. */
  choice: EditorChoice;
  scope: SendScope;
  /** Photos a batch send would include right now. */
  total: number;
  /** Photos waiting in `_Selected`; 0 disables the restore entry. */
  staged: number;
  busy: boolean;
  send: (currentPath: string | null, currentName: string | null) => Promise<void>;
  choose: (choice: EditorChoice) => void;
  setScope: (scope: SendScope) => void;
  pickCustom: () => Promise<void>;
  restore: () => Promise<void>;
  /** Re-reads the `_Selected` count (called whenever the menu opens). */
  refreshStaged: () => void;
}

interface Options {
  /** Every kept photo of the folder; rejected ones already left the list. */
  photos: PhotoEntry[];
  /** Photos matching the active filter. */
  visible: PhotoEntry[];
  folder: string | null;
  notify: Notice;
  /** Awaited before sending, so every star and label is on disk first. */
  flushMarks: () => Promise<void>;
  /** Re-scans the folder after files moved in or out. */
  onChanged: () => void | Promise<void>;
}

/**
 * One-click hand-off to a photo editor.
 *
 * Detection runs once per session and the chosen target and scope are
 * remembered. Lightroom Classic imports a folder instead of a file list, so its
 * batch is staged into `<folder>/_Selected` first and can be restored later.
 */
export function useSendToEditor({ photos, visible, folder, notify, flushMarks, onChanged }: Options): SendToEditor {
  const [editors, setEditors] = useState<PhotoEditor[]>([]);
  const [choice, setChoice] = useState<EditorChoice | null>(null);
  const [scope, setScopeState] = useState<SendScope>(() => parseStoredScope(readRaw(SCOPE_KEY)));
  const [staged, setStaged] = useState(0);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  // A registry scan is cheap but pointless to repeat: once per session.
  useEffect(() => {
    let cancelled = false;

    void detectPhotoEditors()
      .then((found) => {
        if (cancelled) return;
        setEditors(found);
        setChoice((current) => current ?? resolveChoice(parseStoredChoice(readRaw(CHOICE_KEY)), found));
      })
      .catch(() => {
        if (cancelled) return;
        setChoice((current) => current ?? resolveChoice(parseStoredChoice(readRaw(CHOICE_KEY)), []));
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const refreshStaged = useCallback(() => {
    if (!folder) {
      setStaged(0);
      return;
    }
    void countSelectedPhotos(folder)
      .then(setStaged)
      .catch(() => setStaged(0));
  }, [folder]);

  useEffect(refreshStaged, [refreshStaged]);

  const choose = useCallback((next: EditorChoice) => {
    setChoice(next);
    writeRaw(CHOICE_KEY, JSON.stringify(next));
  }, []);

  const setScope = useCallback((next: SendScope) => {
    setScopeState(next);
    writeRaw(SCOPE_KEY, next);
  }, []);

  const pickCustom = useCallback(async () => {
    try {
      const selection = await pickCustomEditor();
      if (typeof selection !== "string") return;
      choose(customChoice(selection));
    } catch (cause) {
      notify(`無法選擇程式：${describe(cause)}`, "error");
    }
  }, [choose, notify]);

  const effective = choice ?? SYSTEM_CHOICE;

  const send = useCallback(
    async (currentPath: string | null, currentName: string | null) => {
      if (busyRef.current) return;

      const paths = pickSendPaths(photos, currentPath, scope, visible);
      if (paths.length === 0) {
        notify(
          scope === "filtered"
            ? "目前篩選沒有可送出的照片"
            : scope === "all"
              ? "目前沒有可送出的照片"
              : "尚未選擇照片",
        );
        return;
      }

      busyRef.current = true;
      setBusy(true);

      try {
        // Stars and labels are written in the background; let them land first.
        await flushMarks();

        // Lightroom gets a staged folder, everything else a plain file list.
        const stage = isLightroomTarget(effective);
        const count = await openInEditor(
          paths,
          effective.kind === "system" ? null : effective.path,
          stage,
        );

        notify(
          sendToast({ scope, count, editor: effective.name, firstName: currentName, staged: stage }),
          "info",
          stage ? 5200 : undefined,
        );

        if (stage) {
          clearImageCache();
          refreshStaged();
          await onChanged();
        }
      } catch (cause) {
        notify(`送修失敗：${describe(cause)}`, "error");
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [
      effective,
      flushMarks,
      notify,
      onChanged,
      photos,
      refreshStaged,
      scope,
      visible,
    ],
  );

  const restore = useCallback(async () => {
    if (!folder || busyRef.current) return;

    busyRef.current = true;
    setBusy(true);

    try {
      const count = await restoreSelectedPhotos(folder);
      notify(count > 0 ? restoreToast(count) : "沒有需要還原的照片", "info", count > 0 ? 4200 : undefined);
      refreshStaged();
      if (count > 0) {
        clearImageCache();
        await onChanged();
      }
    } catch (cause) {
      notify(`還原失敗：${describe(cause)}`, "error");
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [folder, notify, onChanged, refreshStaged]);

  return {
    editors,
    choice: effective,
    scope,
    total: photos.length,
    staged,
    busy,
    send,
    choose,
    setScope,
    pickCustom,
    restore,
    refreshStaged,
  };
}
