import { useCallback, useEffect, useRef, useState } from "react";

import "./App.css";
import { warmFolder, isRejectFolder } from "./api";
import { labelColour, labelTitle } from "./components/ColorLabelPicker";
import { EmptyState } from "./components/EmptyState";
import { Filmstrip } from "./components/Filmstrip";
import { ExifCard } from "./components/ExifCard";
import { FilterBar } from "./components/FilterBar";
import { HistogramPanel } from "./components/HistogramPanel";
import { RatingStars } from "./components/RatingStars";
import { StatusBar } from "./components/StatusBar";
import { ToastStack } from "./components/Toast";
import { UpdatePrompt } from "./components/UpdatePrompt";
import { Viewer } from "./components/Viewer";
import type { RenderTier } from "./components/Viewer";
import type { AnalysisState } from "./hooks/useImageAnalysis";
import { usePhotoLibrary } from "./hooks/usePhotoLibrary";
import { usePreloader } from "./hooks/usePreloader";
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

const EMPTY_ANALYSIS: AnalysisState = { histogram: null, mask: null, analysing: false, error: null };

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
  } = usePhotoLibrary(push);

  const { inspector, clipping, filmstrip, toggleInspector, toggleClipping, toggleFilmstrip } = useViewToggles();

  // Silent, once per session, and never allowed to interrupt culling.
  const updater = useUpdater();
  const updatePromptOpen = updater.update !== null;
  const dismissUpdate = updater.dismiss;

  const [analysis, setAnalysis] = useState<{ state: AnalysisState; tier: RenderTier } | null>(null);

  const handleAnalysis = useCallback((state: AnalysisState, tier: RenderTier) => {
    setAnalysis({ state, tier });
  }, []);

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
    (value: number) => {
      rate(value);
      flashHud();
    },
    [flashHud, rate],
  );

  const handleLabel = useCallback(
    (value: string | null) => {
      label(value);
      flashHud();
    },
    [flashHud, label],
  );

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

      const withCommand = event.metaKey || event.ctrlKey;
      if (withCommand) {
        if (event.code === "KeyZ") {
          event.preventDefault();
          undo();
        }
        return;
      }
      if (event.altKey) return;

      // Digits work on any layout and on the numeric keypad.
      const digit = /^(?:Digit|Numpad)([0-9])$/.exec(event.code);
      if (digit) {
        const value = Number(digit[1]);
        event.preventDefault();

        if (value === 0) handleRate(0);
        else if (value <= 5) handleRate(value);
        else handleLabel(LABEL_KEYS[`Digit${value}`] ?? null);
        return;
      }

      switch (event.code) {
        case "Escape":
          event.preventDefault();
          resetFilter();
          break;
        case "Backquote":
          event.preventDefault();
          handleLabel(null);
          break;
        case "KeyX":
        case "Delete":
        case "Backspace":
          event.preventDefault();
          reject();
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
          void openFolder();
          break;
        case "KeyH":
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
        default:
          // `KeyZ` (fit / 100%) is handled by the viewer.
          break;
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    dismissUpdate,
    handleLabel,
    handleRate,
    next,
    openFolder,
    previous,
    reject,
    resetFilter,
    select,
    toggleClipping,
    toggleFilmstrip,
    toggleInspector,
    undo,
    updatePromptOpen,
    visible.length,
  ]);

  const filmstripOpen = filmstrip && visible.length > 0;
  const insideRejectFolder = isRejectFolder(folder);

  return (
    <div className="app">
      <header className="toolbar">
        <button type="button" className="button" onClick={() => void openFolder()}>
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
          onClick={reject}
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
          {active ? (
            <Viewer
              photo={active}
              info={infos[active.path] ?? null}
              thumbsVersion={thumbsVersion}
              onThumbsReady={handleThumbsReady}
              onStateChange={handleViewerState}
              analyze={inspector || clipping}
              showClipping={clipping}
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

          {hudVisible && current ? (
            <div className="hud" key={hudTick}>
              <RatingStars rating={current.rating} size="lg" />
              {current.label ? (
                <span className="hud__label" style={{ backgroundColor: labelColour(current.label) }}>
                  {labelTitle(current.label) ?? current.label}
                </span>
              ) : null}
            </div>
          ) : null}
        </main>

        {inspector && active ? (
          <aside className="sidebar" aria-label="檢視面板">
            <HistogramPanel
              state={analysis?.state ?? EMPTY_ANALYSIS}
              tier={analysis?.tier ?? "fast"}
              onHide={toggleInspector}
            />
            <ExifCard photo={active} info={infos[active.path] ?? null} />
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
        photo={current}
        index={index}
        total={visible.length}
        info={current ? infos[current.path] ?? null : null}
        zoomPercent={viewer.percent}
        zoomMode={viewer.mode}
        tier={viewer.tier}
        onRate={handleRate}
        onLabel={handleLabel}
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

      <ToastStack toasts={toasts} />
    </div>
  );
}

export default App;
