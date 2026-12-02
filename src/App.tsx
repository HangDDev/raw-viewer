import { useCallback, useEffect, useRef, useState } from "react";

import "./App.css";
import { warmFolder, isRejectFolder } from "./api";
import { PEAKING_COLOURS, type PeakingColor, type PeakingSensitivity } from "./analysisMath";
import { labelColour, labelTitle } from "./components/ColorLabelPicker";
import { CompareView } from "./components/CompareView";
import { EmptyState } from "./components/EmptyState";
import { Filmstrip } from "./components/Filmstrip";
import { ExifCard } from "./components/ExifCard";
import { FilterBar } from "./components/FilterBar";
import { HistogramPanel } from "./components/HistogramPanel";
import { RatingStars } from "./components/RatingStars";
import { SendToEditorButton } from "./components/SendToEditorButton";
import { ShortcutModal } from "./components/ShortcutModal";
import { StatusBar } from "./components/StatusBar";
import { ToastStack } from "./components/Toast";
import { UpdatePrompt } from "./components/UpdatePrompt";
import { Viewer } from "./components/Viewer";
import type { RenderTier } from "./components/Viewer";
import type { AnalysisState } from "./hooks/useImageAnalysis";
import { useRawSensorAnalysis } from "./hooks/useRawSensorAnalysis";
import { useCompareMode } from "./hooks/useCompareMode";
import { usePhotoLibrary } from "./hooks/usePhotoLibrary";
import { usePreloader } from "./hooks/usePreloader";
import { useSendToEditor } from "./hooks/useSendToEditor";
import { useToasts } from "./hooks/useToasts";
import { useUpdater } from "./hooks/useUpdater";
import { useViewToggles } from "./hooks/useViewToggles";
import type { ZoomMode } from "./hooks/useZoomPan";

interface ViewerState {
  percent: number;
  mode: ZoomMode;
  tier: RenderTier;
}

/** Digit keys 6 - 9 mapped to the canonical Adobe colour names. */
const LABEL_KEYS: Record<string, string> = {
  Digit6: "Red",
  Digit7: "Yellow",
  Digit8: "Green",
  Digit9: "Blue",
};

/** How long the corner HUD stays visible after a rating/label change. */
const HUD_VISIBLE_MS = 1200;

/** Peaking swatches, derived from the algorithm colours so they cannot drift. */
const PEAKING_TITLES: Record<PeakingColor, string> = {
  red: "紅色峰值",
  green: "綠色峰值",
  blue: "藍色峰值",
};

const PEAKING_SWATCHES = (["red", "green", "blue"] as const).map((value) => {
  const [red, green, blue] = PEAKING_COLOURS[value];
  return { value, colour: `rgb(${red}, ${green}, ${blue})`, title: PEAKING_TITLES[value] };
});

const PEAKING_LEVELS: PeakingSensitivity[] = ["low", "medium", "high"];
const PEAKING_LEVEL_LABELS: Record<PeakingSensitivity, string> = { low: "低", medium: "中", high: "高" };

const EMPTY_ANALYSIS: AnalysisState = {
  histogram: null,
  mask: null,
  peaking: null,
  analysing: false,
  error: null,
};

function App() {
  const { toasts, push } = useToasts();
  const {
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
    active,
    settledIndex,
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
  } = usePhotoLibrary(push);

  const {
    inspector,
    clipping,
    filmstrip,
    peaking,
    peakingColor,
    peakingSensitivity,
    toggleInspector,
    toggleClipping,
    toggleFilmstrip,
    togglePeaking,
    setPeakingColor,
    setPeakingSensitivity,
  } = useViewToggles();

  // Split-view pairing (session only). Anchor is a path, the right pane keeps
  // navigating the visible list.
  const {
    enabled: compareEnabled,
    anchorPath: compareAnchorPath,
    anchorPhoto: compareAnchor,
    focusSide: compareFocus,
    syncZoomPan: compareSync,
    enter: compareEnter,
    exit: compareExit,
    swap: compareSwap,
    promote: comparePromote,
    setFocus: compareSetFocus,
    toggleSync: compareToggleSync,
  } = useCompareMode({ visible, index, activePath: active?.path ?? null, select, notify: push });

  // Silent, once per session, and never allowed to interrupt culling.
  // `push` lets the manual check (status bar badge) report its outcome.
  const updater = useUpdater(push);
  const updatePromptOpen = updater.update !== null;
  const dismissUpdate = updater.dismiss;

  // In compare mode every keyboard action targets the focused pane.
  const compareTargetPath = compareEnabled
    ? compareFocus === "left"
      ? (compareAnchorPath ?? undefined)
      : (current?.path ?? undefined)
    : undefined;

  const focusedPhoto = compareEnabled ? (compareFocus === "left" ? compareAnchor : current) : current;

  // On-demand sensor analysis: nothing is decoded until the panel is on (R).
  const rawSensor = useRawSensorAnalysis(focusedPhoto?.path ?? null);

  // One-click hand-off to Lightroom / Photoshop: detection, memory, sending.
  const sendToEditor = useSendToEditor({
    photos,
    folder,
    notify: push,
    flushMarks,
    onChanged: refresh,
  });

  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  const [analysis, setAnalysis] = useState<{ state: AnalysisState; tier: RenderTier } | null>(null);

  const handleAnalysis = useCallback((state: AnalysisState, tier: RenderTier) => {
    setAnalysis({ state, tier });
  }, []);

  const showShortcuts = useCallback(() => setShortcutsOpen(true), []);

  const [viewer, setViewer] = useState<ViewerState>({ percent: 100, mode: "fit", tier: "fast" });
  const [thumbsVersion, setThumbsVersion] = useState(0);
  const [hudTick, setHudTick] = useState(0);
  const [hudVisible, setHudVisible] = useState(false);
  const warmedFolder = useRef<string | null>(null);

  const handleViewerState = useCallback((state: ViewerState) => setViewer(state), []);
  const handleThumbsReady = useCallback(() => setThumbsVersion((version) => version + 1), []);

  // Keeps the [-5, +15] window of the *visible* list fetched and decoded.
  usePreloader(visible, settledIndex, handleThumbsReady);

  // Warm the whole folder once, so switching filters stays instant.
  useEffect(() => {
    if (!folder || photos.length === 0 || warmedFolder.current === folder) return;
    warmedFolder.current = folder;
    void warmFolder(photos.map((photo) => photo.path)).catch(() => {
      /* warm-up is best effort */
    });
  }, [folder, photos]);

  // Corner HUD: makes ratings and colours confirmable from peripheral vision.
  const flashHud = useCallback(() => {
    setHudTick((tick) => tick + 1);
    setHudVisible(true);
  }, []);

  useEffect(() => {
    if (hudTick === 0) return undefined;
    const timer = window.setTimeout(() => setHudVisible(false), HUD_VISIBLE_MS);
    return () => window.clearTimeout(timer);
  }, [hudTick]);

  const handleRate = useCallback(
    (value: number, path?: string) => {
      rate(value, path);
      flashHud();
    },
    [flashHud, rate],
  );

  const handleLabel = useCallback(
    (value: string | null, path?: string) => {
      label(value, path);
      flashHud();
    },
    [flashHud, label],
  );

  /** Leaving compare before scanning: the stored path would be invalid. */
  const openNewFolder = useCallback(() => {
    compareExit();
    void openFolder();
  }, [compareExit, openFolder]);

  // Global shortcuts. `event.code` keeps digits working on any keyboard layout.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) {
        return;
      }

      // The update card is modal: it owns the keyboard while it is visible.
      if (updatePromptOpen) {
        if (event.code === "Escape") {
          event.preventDefault();
          dismissUpdate();
        }
        return;
      }

      // The cheat sheet is modal too: `?` and `Esc` close it, nothing else runs.
      if (shortcutsOpen) {
        if (event.key === "?" || event.code === "Escape") {
          event.preventDefault();
          setShortcutsOpen(false);
        }
        return;
      }

      const withCommand = event.metaKey || event.ctrlKey;
      if (withCommand) {
        if (event.code === "KeyZ") {
          event.preventDefault();
          undo();
        }
        return;
      }
      if (event.altKey) return;

      // `?` arrives as Shift+Slash on US layouts; `event.key` covers the rest.
      if (event.key === "?" || (event.shiftKey && event.code === "Slash")) {
        event.preventDefault();
        setShortcutsOpen(true);
        return;
      }

      // Digits work on any layout and on the numeric keypad.
      const digit = /^(?:Digit|Numpad)([0-9])$/.exec(event.code);
      if (digit) {
        const value = Number(digit[1]);
        event.preventDefault();

        if (value === 0) handleRate(0, compareTargetPath);
        else if (value <= 5) handleRate(value, compareTargetPath);
        else handleLabel(LABEL_KEYS[`Digit${value}`] ?? null, compareTargetPath);
        return;
      }

      switch (event.code) {
        case "Escape":
          event.preventDefault();
          // Leaving compare wins over resetting the filter.
          if (compareEnabled) compareExit();
          else resetFilter();
          break;
        case "KeyC":
          event.preventDefault();
          if (event.shiftKey) compareSwap();
          else if (compareEnabled) compareExit();
          else compareEnter();
          break;
        case "Backquote":
          event.preventDefault();
          handleLabel(null, compareTargetPath);
          break;
        case "KeyX":
        case "Delete":
        case "Backspace":
          event.preventDefault();
          reject(compareTargetPath);
          break;
        case "ArrowRight":
          event.preventDefault();
          next();
          break;
        case "ArrowLeft":
          event.preventDefault();
          previous();
          break;
        case "Home":
          event.preventDefault();
          select(0);
          break;
        case "End":
          event.preventDefault();
          select(visible.length - 1);
          break;
        case "KeyO":
          event.preventDefault();
          openNewFolder();
          break;
        case "KeyH":
          event.preventDefault();
          toggleInspector();
          break;
        case "KeyI":
          // Alias for the sidebar, matching the cheat sheet.
          event.preventDefault();
          toggleInspector();
          break;
        case "KeyJ":
          event.preventDefault();
          toggleClipping();
          break;
        case "KeyF":
          event.preventDefault();
          toggleFilmstrip();
          break;
        case "KeyP":
          event.preventDefault();
          togglePeaking();
          break;
        case "KeyR":
          event.preventDefault();
          // The sensor curve lives in the sidebar, so make sure it is open.
          if (!inspector) toggleInspector();
          rawSensor.toggle();
          break;
        default:
          // `KeyZ` (fit / 100%) is handled by the viewer.
          break;
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    compareAnchorPath,
    compareEnabled,
    compareEnter,
    compareExit,
    compareFocus,
    compareSwap,
    compareTargetPath,
    current?.path,
    dismissUpdate,
    handleLabel,
    handleRate,
    inspector,
    next,
    openNewFolder,
    previous,
    rawSensor.toggle,
    reject,
    resetFilter,
    select,
    shortcutsOpen,
    toggleClipping,
    toggleFilmstrip,
    toggleInspector,
    togglePeaking,
    undo,
    updatePromptOpen,
    visible.length,
  ]);

  const filmstripOpen = filmstrip && visible.length > 0;
  const insideRejectFolder = isRejectFolder(folder);

  return (
    <div className="app">
      <header className="toolbar">
        <button type="button" className="button" onClick={openNewFolder}>
          開啟資料夾
        </button>
        <span className="toolbar__folder" title={folder ?? undefined}>
          {folder ?? "尚未選擇資料夾"}
        </span>
        <span className="toolbar__spacer" />
        <button
          type="button"
          className="toggle toggle--solid"
          disabled={!current || insideRejectFolder}
          onClick={() => reject()}
          title={
            insideRejectFolder
              ? "此目錄已是隔離目錄，無法再次隔離 (X)"
              : "隔離目前照片到 _Rejected (X / Delete)"
          }
        >
          隔離 (X)
        </button>
        <button
          type="button"
          className="toggle"
          disabled={undoDepth === 0}
          onClick={undo}
          title="復原上一次隔離 (Ctrl+Z)"
        >
          復原隔離{undoDepth > 0 ? ` (${undoDepth})` : ""}
        </button>
        <button type="button" className="toggle" onClick={resetFilter} title="重設篩選 (Esc)">
          重設
        </button>
        <span className="toolbar__divider" />
        <button
          type="button"
          className={`toggle${inspector ? " is-on" : ""}`}
          title="檢視面板：直方圖與拍攝參數 (H)"
          onClick={toggleInspector}
        >
          檢視面板
        </button>
        <button
          type="button"
          className={`toggle${clipping ? " is-on" : ""}`}
          title="高光溢出 / 陰影溢出警告 (J)"
          onClick={toggleClipping}
        >
          高光/陰影溢出
        </button>
        <button
          type="button"
          className={`toggle${peaking ? " is-on" : ""}`}
          title="焦點峰值：以邊緣高亮輔助手動對焦 (P)"
          onClick={togglePeaking}
        >
          峰值對焦 (P)
        </button>
        {peaking ? (
          <div className="peaking-controls" role="group" aria-label="焦點峰值設定">
            {PEAKING_SWATCHES.map((swatch) => (
              <button
                key={swatch.value}
                type="button"
                className={`peaking-swatch${peakingColor === swatch.value ? " is-active" : ""}`}
                style={{ backgroundColor: swatch.colour }}
                title={swatch.title}
                aria-label={swatch.title}
                aria-pressed={peakingColor === swatch.value}
                onClick={() => setPeakingColor(swatch.value)}
              />
            ))}
            <button
              type="button"
              className="peaking-level"
              title="峰值靈敏度（低 → 中 → 高）"
              onClick={() =>
                setPeakingSensitivity(
                  PEAKING_LEVELS[(PEAKING_LEVELS.indexOf(peakingSensitivity) + 1) % PEAKING_LEVELS.length],
                )
              }
            >
              {PEAKING_LEVEL_LABELS[peakingSensitivity]}
            </button>
          </div>
        ) : null}
        <button
          type="button"
          className={`toggle${compareEnabled ? " is-on" : ""}`}
          disabled={visible.length < 2}
          onClick={() => (compareEnabled ? compareExit() : compareEnter())}
          title={visible.length < 2 ? "至少需要兩張照片才能對比" : "雙圖同步對比 (C) · Shift+C 互換左右"}
        >
          雙圖對比 (C)
        </button>
        <SendToEditorButton
          editors={sendToEditor.editors}
          choice={sendToEditor.choice}
          scope={sendToEditor.scope}
          total={sendToEditor.total}
          filtered={visible.length}
          staged={sendToEditor.staged}
          busy={sendToEditor.busy}
          disabled={photos.length === 0}
          onSend={() => void sendToEditor.send(focusedPhoto?.path ?? null, focusedPhoto?.name ?? null)}
          onChoose={sendToEditor.choose}
          onScope={sendToEditor.setScope}
          onPickCustom={() => void sendToEditor.pickCustom()}
          onRestore={() => void sendToEditor.restore()}
          onOpenMenu={sendToEditor.refreshStaged}
        />
      </header>

      {photos.length > 0 ? (
        <FilterBar
          photos={photos}
          shown={visible.length}
          filter={filter}
          onToggleRating={toggleRatingChip}
          onToggleLabel={toggleLabelChip}
          onJoinChange={setChipJoin}
          onQueryChange={setFilterQuery}
        />
      ) : null}

      <div className="workspace-row">
        <main className="workspace">
          {compareEnabled && compareAnchor && active ? (
            <CompareView
              anchor={compareAnchor}
              candidate={active}
              infos={infos}
              thumbsVersion={thumbsVersion}
              onThumbsReady={handleThumbsReady}
              focusSide={compareFocus}
              onFocus={compareSetFocus}
              sync={compareSync}
              onToggleSync={compareToggleSync}
              onSwap={compareSwap}
              onPromote={comparePromote}
              inspector={inspector}
              showClipping={clipping}
              showPeaking={peaking}
              peakingColor={peakingColor}
              peakingSensitivity={peakingSensitivity}
              onStateChange={handleViewerState}
              onAnalysisChange={handleAnalysis}
              onRate={handleRate}
              onLabel={handleLabel}
              ensureInfo={ensureInfo}
            />
          ) : active ? (
            <Viewer
              photo={active}
              info={infos[active.path] ?? null}
              thumbsVersion={thumbsVersion}
              onThumbsReady={handleThumbsReady}
              onStateChange={handleViewerState}
              analyze={inspector || clipping || peaking}
              showClipping={clipping}
              showPeaking={peaking}
              peakingColor={peakingColor}
              peakingSensitivity={peakingSensitivity}
              onAnalysisChange={handleAnalysis}
            />
          ) : photos.length > 0 ? (
            <div className="empty-state">
              <p className="empty-state__description">目前篩選沒有符合的照片</p>
              <button type="button" className="button button--primary" onClick={resetFilter}>
                顯示全部
              </button>
            </div>
          ) : (
            <EmptyState isScanning={isScanning} error={error} onOpenFolder={() => void openFolder()} />
          )}

          {hudVisible && focusedPhoto ? (
            <div className="hud" key={hudTick}>
              <RatingStars rating={focusedPhoto.rating} size="lg" />
              {focusedPhoto.label ? (
                <span className="hud__label" style={{ backgroundColor: labelColour(focusedPhoto.label) }}>
                  {labelTitle(focusedPhoto.label) ?? focusedPhoto.label}
                </span>
              ) : null}
            </div>
          ) : null}
        </main>

        {inspector && focusedPhoto ? (
          <aside className="sidebar" aria-label="檢視面板">
            <HistogramPanel
              state={analysis?.state ?? EMPTY_ANALYSIS}
              tier={analysis?.tier ?? "fast"}
              onHide={toggleInspector}
              raw={{
                enabled: rawSensor.enabled,
                data: rawSensor.data,
                loading: rawSensor.loading,
                error: rawSensor.error,
                ev: rawSensor.ev,
                onEvChange: rawSensor.setEv,
                onToggle: rawSensor.toggle,
              }}
            />
            <ExifCard photo={focusedPhoto} info={infos[focusedPhoto.path] ?? null} />
          </aside>
        ) : null}
      </div>

      {visible.length > 0 ? (
        <button
          type="button"
          className={`filmstrip-handle${filmstripOpen ? " is-open" : ""}`}
          aria-expanded={filmstripOpen}
          aria-label={filmstripOpen ? "收合膠片條" : "展開膠片條"}
          title={`${filmstripOpen ? "收合" : "展開"}膠片條 (F)`}
          onClick={toggleFilmstrip}
        >
          <span className="filmstrip-handle__arrow">{filmstripOpen ? "▼" : "▲"}</span>
        </button>
      ) : null}

      {filmstripOpen ? (
        <Filmstrip photos={visible} index={index} onSelect={select} onThumbsReady={handleThumbsReady} />
      ) : null}

      <StatusBar
        photo={focusedPhoto}
        index={index}
        total={visible.length}
        info={focusedPhoto ? (infos[focusedPhoto.path] ?? null) : null}
        zoomPercent={viewer.percent}
        zoomMode={viewer.mode}
        tier={viewer.tier}
        onRate={handleRate}
        onLabel={handleLabel}
        appVersion={updater.currentVersion}
        checkingUpdate={updater.checking}
        onCheckUpdate={updater.checkNow}
        onShowShortcuts={showShortcuts}
      />

      {updater.update ? (
        <UpdatePrompt
          update={updater.update}
          phase={updater.phase}
          downloaded={updater.downloaded}
          total={updater.total}
          error={updater.error}
          onInstall={updater.install}
          onDismiss={updater.dismiss}
        />
      ) : null}

      <ShortcutModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />

      <ToastStack toasts={toasts} />
    </div>
  );
}

export default App;
