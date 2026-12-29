import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  getImageInfo,
  listImages,
  pickFolder,
  previewUrl,
  rejectDepth,
  rejectPhoto,
  setLabel,
  setRating,
  undoReject,
} from "../api";
import {
  chipsToNode,
  chipsToQuery,
  nodeToChips,
  toggleLabel,
  toggleRating,
  EMPTY_CHIPS,
  type ChipJoin,
  type ChipSelection,
} from "../filterChips";
import { FilterSyntaxError, evaluateFilter, parseFilter, type FilterNode } from "../filterParser";
import { clearImageCache, hasThumb, invalidateThumb } from "../imageCache";
import type { ImageInfo, PhotoEntry } from "../types";
import { useDebouncedValue } from "./useDebouncedValue";

/**
 * How long the user has to rest on a photo before it is loaded. Rapid key
 * presses therefore never trigger a load for the photos passed on the way.
 */
const SETTLE_DELAY_MS = 120;

export type NoticeKind = "info" | "error";
export type Notice = (text: string, kind?: NoticeKind, durationMs?: number) => void;

/** Dual-mode filter state: chips and a free-form expression stay in sync. */
export interface FilterState {
  /** AST used for filtering - always the last *valid* expression. */
  ast: FilterNode;
  /** Raw text of the query box. */
  query: string;
  /** Chip selection (kept in sync whenever the expression is chip-shaped). */
  chips: ChipSelection;
  mode: "chips" | "custom";
  /** Parse error, shown as a gentle hint while the list keeps the last result. */
  error: string | null;
}

function initialFilter(): FilterState {
  return { ast: { kind: "all" }, query: "", chips: { ...EMPTY_CHIPS }, mode: "chips", error: null };
}

export interface PhotoLibrary {
  folder: string | null;
  /** Every photo of the folder, with its rating and label. */
  photos: PhotoEntry[];
  /** Photos matching the active filter; `index` points into this list. */
  visible: PhotoEntry[];
  filter: FilterState;
  toggleRatingChip: (rating: number, extend: boolean) => void;
  toggleLabelChip: (label: string | null, extend: boolean) => void;
  setChipJoin: (join: ChipJoin) => void;
  setFilterQuery: (query: string) => void;
  resetFilter: () => void;
  /** Immediate index into `visible`. */
  index: number;
  /** Immediate photo. */
  current: PhotoEntry | null;
  /** Index after the settle delay (or immediately for warm photos). */
  settledIndex: number;
  /** Photo that the viewer / preloader / metadata fetch should use. */
  active: PhotoEntry | null;
  /** Image geometry cache keyed by absolute path. */
  infos: Record<string, ImageInfo>;
  isScanning: boolean;
  error: string | null;
  /** Pending undo entries. */
  undoDepth: number;
  openFolder: () => Promise<void>;
  select: (index: number) => void;
  next: () => void;
  previous: () => void;
  /** Rate one photo; `path` defaults to the current one (compare panes pass it). */
  rate: (rating: number, path?: string) => void;
  label: (label: string | null, path?: string) => void;
  reject: (path?: string) => void;
  undo: () => void;
  /** Loads the geometry / EXIF of one photo once (dedupe by path). */
  ensureInfo: (path: string) => void;
  /**
   * Resolves once every pending rating / label write has reached the disk.
   *
   * Used before handing files to a photo editor, which may read the sidecars
   * immediately after opening them.
   */
  flushMarks: () => Promise<void>;
  /** Re-reads the folder after files were moved by the send / restore action. */
  refresh: () => Promise<void>;
}

function clampIndex(value: number, length: number): number {
  if (length <= 0) return 0;
  return Math.min(Math.max(value, 0), length - 1);
}

/** Same ordering the backend uses when it scans the folder. */
function sortPhotos(list: PhotoEntry[]): PhotoEntry[] {
  return [...list].sort((left, right) => {
    const leftKey = left.name.toLowerCase();
    const rightKey = right.name.toLowerCase();
    if (leftKey !== rightKey) return leftKey < rightKey ? -1 : 1;
    if (left.name === right.name) return 0;
    return left.name < right.name ? -1 : 1;
  });
}

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export function usePhotoLibrary(notify: Notice): PhotoLibrary {
  const [folder, setFolder] = useState<string | null>(null);
  const [photos, setPhotos] = useState<PhotoEntry[]>([]);
  const [filter, setFilterState] = useState<FilterState>(initialFilter);
  const ratingAnchor = useRef<number | null>(null);
  const labelAnchor = useRef<string | null | undefined>(undefined);
  const [index, setIndex] = useState(0);
  const [infos, setInfos] = useState<Record<string, ImageInfo>>({});
  const [isScanning, setIsScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [undoDepth, setUndoDepth] = useState(0);
  const [selectRequest, setSelectRequest] = useState<string | null>(null);
  /** Paths whose geometry has already been requested (dedupe). */
  const infoRequests = useRef<Set<string>>(new Set());
  /** Sidecar writes still in flight, awaited by `flushMarks`. */
  const pendingWrites = useRef<Set<Promise<unknown>>>(new Set());
  /** Per-path write generations so stale failures never roll back newer marks. */
  const ratingSeqRef = useRef<Map<string, number>>(new Map());
  const labelSeqRef = useRef<Map<string, number>>(new Map());

  /** Remembers a sidecar write so a later `flushMarks` can wait for it. */
  const trackWrite = useCallback((task: Promise<unknown>) => {
    pendingWrites.current.add(task);
    void task.then(() => pendingWrites.current.delete(task));
  }, []);

  const visible = useMemo(
    () => photos.filter((photo) => evaluateFilter(filter.ast, photo)),
    [photos, filter.ast],
  );

  const openFolder = useCallback(async () => {
    try {
      const selection = await pickFolder();
      if (typeof selection !== "string") return;

      setIsScanning(true);
      setError(null);

      const entries = await listImages(selection);
      clearImageCache();
      setFolder(selection);
      setPhotos(entries);
      setFilterState(initialFilter());
      ratingAnchor.current = null;
      labelAnchor.current = undefined;
      setIndex(0);
      setInfos({});
      infoRequests.current.clear();
      ratingSeqRef.current.clear();
      labelSeqRef.current.clear();

      void rejectDepth()
        .then(setUndoDepth)
        .catch(() => setUndoDepth(0));

      if (entries.length === 0) {
        setError("此資料夾沒有支援的 RAW / JPG 檔案");
      }
    } catch (cause) {
      setError(describe(cause));
    } finally {
      setIsScanning(false);
    }
  }, []);

  // Keep the index inside the list when photos are filtered or rejected.
  useEffect(() => {
    setIndex((current) => clampIndex(current, visible.length));
  }, [visible.length]);

  /** Applies a filter, keeping the current photo on screen whenever possible. */
  const applyFilter = useCallback(
    (next: FilterState) => {
      const currentPath = visible[index]?.path ?? null;
      const nextVisible = photos.filter((photo) => evaluateFilter(next.ast, photo));

      setFilterState(next);

      if (currentPath) {
        const found = nextVisible.findIndex((photo) => photo.path === currentPath);
        if (found >= 0) {
          setIndex(found);
          return;
        }
      }
      setIndex((current) => clampIndex(current, nextVisible.length));
    },
    [index, photos, visible],
  );

  /** Chips are authoritative in chip mode: derive the AST and the query text. */
  const applyChips = useCallback(
    (chips: ChipSelection) => {
      applyFilter({ ast: chipsToNode(chips), query: chipsToQuery(chips), chips, mode: "chips", error: null });
    },
    [applyFilter],
  );

  const toggleRatingChip = useCallback(
    (rating: number, extend: boolean) => {
      const anchor = ratingAnchor.current;
      const chips = toggleRating(filter.chips, rating, extend && anchor !== null, anchor);
      ratingAnchor.current = rating;
      applyChips(chips);
    },
    [applyChips, filter.chips],
  );

  const toggleLabelChip = useCallback(
    (label: string | null, extend: boolean) => {
      const anchor = labelAnchor.current;
      const chips = toggleLabel(filter.chips, label, extend && anchor !== undefined, anchor);
      labelAnchor.current = label;
      applyChips(chips);
    },
    [applyChips, filter.chips],
  );

  const setChipJoin = useCallback(
    (join: ChipJoin) => applyChips({ ...filter.chips, join }),
    [applyChips, filter.chips],
  );

  const setFilterQuery = useCallback(
    (query: string) => {
      try {
        const ast = parseFilter(query);
        const chips = nodeToChips(ast);

        if (chips) {
          applyFilter({ ast, query, chips, mode: "chips", error: null });
          return;
        }
        // Valid but not expressible with chips: keep the chips for reference.
        applyFilter({ ast, query, chips: filter.chips, mode: "custom", error: null });
      } catch (cause) {
        const message =
          cause instanceof FilterSyntaxError
            ? `${cause.message}（第 ${cause.position + 1} 個字元）`
            : describe(cause);

        // Keep the previous AST so the list never flickers while typing.
        setFilterState((current) => ({ ...current, query, mode: "custom", error: message }));
      }
    },
    [applyFilter, filter.chips],
  );

  const resetFilter = useCallback(() => {
    ratingAnchor.current = null;
    labelAnchor.current = undefined;
    applyFilter(initialFilter());
  }, [applyFilter]);

  const select = useCallback(
    (nextIndex: number) => setIndex(clampIndex(nextIndex, visible.length)),
    [visible.length],
  );

  const next = useCallback(() => {
    setIndex((current) => clampIndex(current + 1, visible.length));
  }, [visible.length]);

  const previous = useCallback(() => {
    setIndex((current) => clampIndex(current - 1, visible.length));
  }, [visible.length]);

  const patchPhoto = useCallback((path: string, patch: Partial<Pick<PhotoEntry, "rating" | "label">>) => {
    setPhotos((list) => list.map((photo) => (photo.path === path ? { ...photo, ...patch } : photo)));
  }, []);

  /** `path` lets the compare panes address a photo that is not the current one. */
  const resolveTarget = useCallback(
    (path?: string): PhotoEntry | null =>
      path ? (photos.find((item) => item.path === path) ?? null) : (visible[index] ?? null),
    [index, photos, visible],
  );

  const rate = useCallback(
    (rating: number, path?: string) => {
      const photo = resolveTarget(path);
      if (!photo) return;

      const target = photo.path;
      const clamped = Math.max(0, Math.min(5, Math.round(rating)));
      const previous = photo.rating;
      const seq = (ratingSeqRef.current.get(target) ?? 0) + 1;
      ratingSeqRef.current.set(target, seq);

      patchPhoto(target, { rating: clamped });

      const write = setRating(target, clamped)
        .then((meta) => {
          if (ratingSeqRef.current.get(target) !== seq) return;
          setPhotos((list) =>
            list.map((item) =>
              item.path === target && item.rating === clamped
                ? { ...item, rating: meta.rating, label: meta.label }
                : item,
            ),
          );
          if (!evaluateFilter(filter.ast, { rating: meta.rating, label: meta.label })) {
            notify("已移出目前篩選");
          }
        })
        .catch((cause: unknown) => {
          if (ratingSeqRef.current.get(target) === seq) {
            patchPhoto(target, { rating: previous });
          }
          notify(`星等寫入失敗：${describe(cause)}`, "error");
        });

      trackWrite(write);
    },
    [filter, notify, patchPhoto, resolveTarget, trackWrite],
  );

  const label = useCallback(
    (nextLabel: string | null, path?: string) => {
      const photo = resolveTarget(path);
      if (!photo) return;

      const target = photo.path;
      const previous = photo.label;
      const seq = (labelSeqRef.current.get(target) ?? 0) + 1;
      labelSeqRef.current.set(target, seq);

      patchPhoto(target, { label: nextLabel });

      const write = setLabel(target, nextLabel)
        .then((meta) => {
          if (labelSeqRef.current.get(target) !== seq) return;
          setPhotos((list) =>
            list.map((item) =>
              item.path === target && item.label === nextLabel
                ? { ...item, rating: meta.rating, label: meta.label }
                : item,
            ),
          );
          if (!evaluateFilter(filter.ast, { rating: meta.rating, label: meta.label })) {
            notify("已移出目前篩選");
          }
        })
        .catch((cause: unknown) => {
          if (labelSeqRef.current.get(target) === seq) {
            patchPhoto(target, { label: previous });
          }
          notify(`顏色標籤寫入失敗：${describe(cause)}`, "error");
        });

      trackWrite(write);
    },
    [filter, notify, patchPhoto, resolveTarget, trackWrite],
  );

  const reject = useCallback(
    (path?: string) => {
      const photo = resolveTarget(path);
      if (!photo) return;

      void rejectPhoto(photo.path)
        .then((result) => {
          invalidateThumb(photo.path, previewUrl(photo.path));
          infoRequests.current.delete(photo.path);
          setPhotos((list) => list.filter((item) => item.path !== photo.path));
          setUndoDepth(result.depth);
          notify(`已隔離 ${photo.name}（Ctrl+Z 可復原）`);
        })
        .catch((cause: unknown) => {
          notify(`無法隔離 ${photo.name}：${describe(cause)}`, "error");
        });
    },
    [notify, resolveTarget],
  );

  const undo = useCallback(() => {
    void undoReject()
      .then((restored) => {
        if (!restored) {
          notify("沒有可復原的隔離");
          return;
        }

        invalidateThumb(restored.path, previewUrl(restored.path));
        infoRequests.current.delete(restored.path);
        setUndoDepth((depth) => Math.max(0, depth - 1));
        setPhotos((list) => sortPhotos([...list.filter((item) => item.path !== restored.path), restored]));

        if (!evaluateFilter(filter.ast, restored)) {
          resetFilter();
        }
        setSelectRequest(restored.path);
        notify(`已復原 ${restored.name}`);
      })
      .catch((cause: unknown) => notify(`無法復原：${describe(cause)}`, "error"));
  }, [filter, notify, resetFilter]);

  // Jump to a photo that was just restored from the isolation folder.
  useEffect(() => {
    if (!selectRequest) return;

    const found = visible.findIndex((photo) => photo.path === selectRequest);
    if (found >= 0) setIndex(found);
    setSelectRequest(null);
  }, [selectRequest, visible]);

  const current = visible[index] ?? null;

  // 0 ms switch for pre-read neighbours, 120 ms settle otherwise.
  const currentIsWarm = current ? hasThumb(current.path) : false;
  const settledIndex = useDebouncedValue(index, SETTLE_DELAY_MS, currentIsWarm, visible);
  const active = visible[settledIndex] ?? null;
  const activePath = active?.path;

  /** Loads the geometry of one photo once; failures are retried later. */
  const ensureInfo = useCallback((path: string) => {
    if (!path || infoRequests.current.has(path)) return;
    infoRequests.current.add(path);

    void getImageInfo(path)
      .then((info) => setInfos((cache) => ({ ...cache, [path]: info })))
      .catch(() => {
        // Forget the failure so a later attempt can retry.
        infoRequests.current.delete(path);
      });
  }, []);

  // Fetch image geometry lazily and remember it for the rest of the session.
  useEffect(() => {
    if (!activePath) return;
    ensureInfo(activePath);
  }, [activePath, ensureInfo]);

  /**
   * Awaits every sidecar write still in flight, plus anything queued while
   * waiting, so an editor opening the files sees the final stars and labels.
   */
  const flushMarks = useCallback(async () => {
    while (pendingWrites.current.size > 0) {
      const pending = [...pendingWrites.current];
      await Promise.all(pending.map((task) => task.catch(() => undefined)));
    }
  }, []);

  /**
   * Re-lists the folder after another feature moved files in or out.
   *
   * The index keeps its place unless the current photo left the folder, in
   * which case the neighbour that took its slot is shown instead.
   */
  const refresh = useCallback(async () => {
    if (!folder) return;

    try {
      const entries = await listImages(folder);
      const currentPath = visible[index]?.path ?? null;
      setPhotos(entries);

      if (!currentPath || !entries.some((photo) => photo.path === currentPath)) {
        const nextVisible = entries.filter((photo) => evaluateFilter(filter.ast, photo));
        setIndex((current) => clampIndex(current, nextVisible.length));
      }
    } catch {
      /* a failed rescan keeps the current list */
    }
  }, [filter.ast, folder, index, visible]);

  return {
    folder,
    photos,
    visible,
    filter,
    toggleRatingChip,
    toggleLabelChip,
    setChipJoin,
    setFilterQuery,
    resetFilter,
    index,
    current,
    settledIndex,
    active,
    infos,
    isScanning,
    error,
    undoDepth,
    openFolder,
    select,
    next,
    previous,
    rate,
    label,
    reject,
    undo,
    ensureInfo,
    flushMarks,
    refresh,
  };
}
