import { useCallback, useEffect, useState } from "react";

import type { CompareSide, PhotoEntry } from "../types";
import type { Notice } from "./usePhotoLibrary";

interface Options {
  visible: PhotoEntry[];
  index: number;
  /** Photo actually on screen (settled); the anchor when entering compare. */
  activePath: string | null;
  select: (index: number) => void;
  notify: Notice;
}

export interface CompareMode {
  enabled: boolean;
  anchorPath: string | null;
  /** Resolved anchor entry, `null` while it is missing from the visible list. */
  anchorPhoto: PhotoEntry | null;
  focusSide: CompareSide;
  syncZoomPan: boolean;
  enter: () => void;
  exit: () => void;
  swap: () => void;
  promote: () => void;
  setFocus: (side: CompareSide) => void;
  toggleSync: () => void;
}

/**
 * Split-view pairing state (session only: an anchor path may not exist after a
 * restart or a folder switch, so nothing here is persisted).
 *
 * The anchor is stored as a path instead of an index because the right pane
 * keeps navigating the visible list; a reconciliation effect guarantees the
 * anchor can never point at a photo that was rejected or filtered away.
 */
export function useCompareMode({ visible, index, activePath, select, notify }: Options): CompareMode {
  const [enabled, setEnabled] = useState(false);
  const [anchorPath, setAnchorPath] = useState<string | null>(null);
  const [focusSide, setFocusSide] = useState<CompareSide>("right");
  const [syncZoomPan, setSyncZoomPan] = useState(true);

  const exit = useCallback(() => {
    setEnabled(false);
    setAnchorPath(null);
    setFocusSide("right");
  }, []);

  const enter = useCallback(() => {
    if (visible.length < 2) {
      notify("至少需要兩張照片才能對比");
      return;
    }

    const lastIndex = visible.length - 1;
    if (index >= lastIndex) {
      // At the end of the list: keep the last photo on the right and compare it
      // with its predecessor, so `C` always shows two different frames.
      setAnchorPath(visible[lastIndex - 1].path);
    } else {
      const anchor = activePath ?? visible[index]?.path ?? null;
      if (!anchor) return;
      setAnchorPath(anchor);
      select(index + 1);
    }

    setFocusSide("right");
    setEnabled(true);
  }, [activePath, index, notify, select, visible]);

  const swap = useCallback(() => {
    const rightPath = visible[index]?.path;
    if (!anchorPath || !rightPath) return;

    const previousAnchorIndex = visible.findIndex((photo) => photo.path === anchorPath);
    setAnchorPath(rightPath);
    if (previousAnchorIndex >= 0) select(previousAnchorIndex);
  }, [anchorPath, index, select, visible]);

  const promote = useCallback(() => {
    const rightPath = visible[index]?.path;
    if (!rightPath) return;

    setAnchorPath(rightPath);
    if (index < visible.length - 1) select(index + 1);
  }, [index, select, visible]);

  const setFocus = useCallback((side: CompareSide) => setFocusSide(side), []);
  const toggleSync = useCallback(() => setSyncZoomPan((current) => !current), []);

  // Opening another folder invalidates every stored path (the app exits the
  // mode before it opens a new folder, see `App.tsx`).

  // The anchor must always exist in the visible list.
  useEffect(() => {
    if (!enabled) return;

    if (!anchorPath) {
      exit();
      return;
    }

    if (visible.length < 2) {
      exit();
      notify("可比對的照片不足，已退出對比");
      return;
    }

    if (visible.some((photo) => photo.path === anchorPath)) return;

    const fallback = visible[Math.max(0, index - 1)];
    const rightPath = visible[index]?.path;

    if (fallback && fallback.path !== rightPath) {
      setAnchorPath(fallback.path);
      notify("基準圖已不在清單，已改用上一張");
      return;
    }

    exit();
    notify("基準圖已不在清單，已退出對比");
  }, [anchorPath, enabled, exit, index, notify, visible]);

  const anchorPhoto = anchorPath ? (visible.find((photo) => photo.path === anchorPath) ?? null) : null;

  return {
    enabled,
    anchorPath,
    anchorPhoto,
    focusSide,
    syncZoomPan,
    enter,
    exit,
    swap,
    promote,
    setFocus,
    toggleSync,
  };
}
