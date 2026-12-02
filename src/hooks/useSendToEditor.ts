import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { open } from "@tauri-apps/plugin-dialog";

import { detectPhotoEditors, openInEditor } from "../api";
import {
  SYSTEM_CHOICE,
  customChoice,
  keeperCount,
  parseStoredChoice,
  pickSendPaths,
  resolveChoice,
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

function readScope(): SendScope {
  return readRaw(SCOPE_KEY) === "keepers" ? "keepers" : "current";
}

export interface SendToEditor {
  /** Editors detected on this machine (empty off Windows or without any). */
  editors: PhotoEditor[];
  /** Remembered target, already validated against the detection result. */
  choice: EditorChoice;
  scope: SendScope;
  /** Photos rated ≥ 4★ in the current list. */
  keepers: number;
  busy: boolean;
  send: (currentPath: string | null, currentName: string | null) => Promise<void>;
  choose: (choice: EditorChoice) => void;
  setScope: (scope: SendScope) => void;
  pickCustom: () => Promise<void>;
}

interface Options {
  /** The currently visible photos: keepers are counted inside this list. */
  photos: PhotoEntry[];
  notify: Notice;
  /** Awaited before sending, so every star and label is on disk first. */
  flushMarks: () => Promise<void>;
}

/**
 * One-click hand-off to a photo editor.
 *
 * Detection runs once per session, the chosen target and scope are remembered,
 * and every send waits for the pending XMP writes so the editor never opens a
 * file with stale metadata.
 */
export function useSendToEditor({ photos, notify, flushMarks }: Options): SendToEditor {
  const [editors, setEditors] = useState<PhotoEditor[]>([]);
  const [choice, setChoice] = useState<EditorChoice | null>(null);
  const [scope, setScopeState] = useState<SendScope>(readScope);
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
      const selection = await open({
        multiple: false,
        directory: false,
        title: "選擇修圖程式",
        filters: [{ name: "可執行檔", extensions: ["exe"] }],
      });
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

      const paths = pickSendPaths(photos, currentPath, scope);
      if (paths.length === 0) {
        notify(scope === "keepers" ? "目前沒有 4★ 以上的精選照片" : "尚未選擇照片");
        return;
      }

      busyRef.current = true;
      setBusy(true);

      try {
        // Stars and labels are written in the background; let them land first.
        await flushMarks();

        const count = await openInEditor(paths, effective.kind === "system" ? null : effective.path);
        notify(sendToast({ scope, count, editor: effective.name, firstName: currentName }));
      } catch (cause) {
        notify(`送修失敗：${describe(cause)}`, "error");
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [effective.kind, effective.name, effective.path, flushMarks, notify, photos, scope],
  );

  const keepers = useMemo(() => keeperCount(photos), [photos]);

  return {
    editors,
    choice: effective,
    scope,
    keepers,
    busy,
    send,
    choose,
    setScope,
    pickCustom,
  };
}
