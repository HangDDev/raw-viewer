import { useEffect, useMemo, useRef } from "react";

import { percentage, type HistogramData } from "../analysisMath";
import type { AnalysisState } from "../hooks/useImageAnalysis";
import {
  MAX_EV,
  MIN_EV,
  clippedRatio,
  formatEv,
  headroomEv,
  sensorView,
  type SensorView,
} from "../rawSensorMath";
import type { RawSensorAnalysis } from "../types";

/** Everything the sensor section needs from `useRawSensorAnalysis`. */
export interface RawPanelState {
  enabled: boolean;
  data: RawSensorAnalysis | null;
  loading: boolean;
  error: string | null;
  ev: number;
  onEvChange: (value: number) => void;
  onToggle: () => void;
}

interface HistogramPanelProps {
  state: AnalysisState;
  tier: "fast" | "full";
  onHide: () => void;
  raw: RawPanelState;
}

/** `12.5%`, `0.42%`: small clipping shares need two decimals to be readable. */
function formatPercent(value: number): string {
  return `${value >= 10 ? value.toFixed(0) : value.toFixed(2)}%`;
}

/* Backing store is drawn at 2x the CSS width (the sidebar is 276px wide with
   12px padding), so the histogram stays crisp on high density displays. */
const WIDTH = 504;
const HEIGHT = 202;

function peakOf(histogram: HistogramData): number {
  let peak = 1;
  for (const bins of [histogram.red, histogram.green, histogram.blue, histogram.luma]) {
    // Ignore the two extreme bins: clipping spikes would flatten everything else.
    for (let bin = 1; bin < bins.length - 1; bin += 1) {
      if (bins[bin] > peak) peak = bins[bin];
    }
  }
  return peak;
}

function fillChannel(context: CanvasRenderingContext2D, bins: Uint32Array, peak: number, style: string): void {
  context.beginPath();
  context.moveTo(0, HEIGHT);
  for (let bin = 0; bin < bins.length; bin += 1) {
    const x = (bin / (bins.length - 1)) * WIDTH;
    const y = HEIGHT - Math.min(1, bins[bin] / peak) * HEIGHT;
    context.lineTo(x, y);
  }
  context.lineTo(WIDTH, HEIGHT);
  context.closePath();
  context.fillStyle = style;
  context.fill();
}

function strokeChannel(context: CanvasRenderingContext2D, bins: Uint32Array, peak: number, style: string): void {
  context.beginPath();
  for (let bin = 0; bin < bins.length; bin += 1) {
    const x = (bin / (bins.length - 1)) * WIDTH;
    const y = HEIGHT - Math.min(1, bins[bin] / peak) * HEIGHT;
    if (bin === 0) context.moveTo(x, y);
    else context.lineTo(x, y);
  }
  context.strokeStyle = style;
  context.lineWidth = 2.4;
  context.stroke();
}

function drawHistogram(canvas: HTMLCanvasElement, histogram: HistogramData | null): void {
  const context = canvas.getContext("2d");
  if (!context) return;

  context.clearRect(0, 0, WIDTH, HEIGHT);
  context.fillStyle = "rgba(16, 16, 18, 0.72)";
  context.fillRect(0, 0, WIDTH, HEIGHT);

  if (!histogram) return;

  const peak = peakOf(histogram);

  context.globalCompositeOperation = "screen";
  fillChannel(context, histogram.red, peak, "rgba(255, 72, 72, 0.6)");
  fillChannel(context, histogram.green, peak, "rgba(72, 220, 120, 0.6)");
  fillChannel(context, histogram.blue, peak, "rgba(80, 140, 255, 0.6)");
  context.globalCompositeOperation = "source-over";

  strokeChannel(context, histogram.luma, peak, "rgba(235, 235, 240, 0.9)");

  context.strokeStyle = "rgba(255, 255, 255, 0.08)";
  context.lineWidth = 2;
  for (const fraction of [0.25, 0.5, 0.75]) {
    const x = Math.round(WIDTH * fraction) + 0.5;
    context.beginPath();
    context.moveTo(x, 0);
    context.lineTo(x, HEIGHT);
    context.stroke();
  }
}

/** Sensor curve: three linear channels, already shifted by the EV slider. */
function drawSensorHistogram(canvas: HTMLCanvasElement, view: SensorView | null): void {
  const context = canvas.getContext("2d");
  if (!context) return;

  context.clearRect(0, 0, WIDTH, HEIGHT);
  context.fillStyle = "rgba(16, 16, 18, 0.72)";
  context.fillRect(0, 0, WIDTH, HEIGHT);

  if (view) {
    context.globalCompositeOperation = "screen";
    fillChannel(context, view.red.bins, view.peak, "rgba(255, 72, 72, 0.62)");
    fillChannel(context, view.green.bins, view.peak, "rgba(72, 220, 120, 0.62)");
    fillChannel(context, view.blue.bins, view.peak, "rgba(80, 140, 255, 0.62)");
    context.globalCompositeOperation = "source-over";
  }

  context.strokeStyle = "rgba(255, 255, 255, 0.08)";
  context.lineWidth = 2;
  for (const fraction of [0.25, 0.5, 0.75]) {
    const x = Math.round(WIDTH * fraction) + 0.5;
    context.beginPath();
    context.moveTo(x, 0);
    context.lineTo(x, HEIGHT);
    context.stroke();
  }
}

/** RGB + luma histogram that sits at the top of the inspector sidebar. */
export function HistogramPanel({ state, tier, onHide, raw }: HistogramPanelProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sensorRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas) drawHistogram(canvas, state.histogram);
  }, [state.histogram]);

  // The EV shift is pure math on the 1024 linear bins, so dragging the slider
  // never waits for the backend.
  const view = useMemo(
    () => (raw.data?.supported ? sensorView(raw.data, raw.ev) : null),
    [raw.data, raw.ev],
  );

  useEffect(() => {
    const canvas = sensorRef.current;
    if (canvas) drawSensorHistogram(canvas, view);
  }, [view]);

  const headroom = raw.data?.supported ? headroomEv(raw.data) : 0;
  const redClip = view ? clippedRatio(view.red) * 100 : 0;
  const greenClip = view ? clippedRatio(view.green) * 100 : 0;
  const blueClip = view ? clippedRatio(view.blue) * 100 : 0;
  const sampleNote = raw.data?.supported
    ? `${raw.data.sampledPixels.toLocaleString("en-US")} 取樣・解碼 ${raw.data.decodeMs} ms・白平衡未套用`
    : null;
  const unsupportedNote =
    !raw.loading && !raw.error && raw.data && !raw.data.supported
      ? raw.data.isRaw
        ? "此感測器排列暫不支援（非 Bayer）"
        : "此檔案沒有感測器資料（JPEG 或未支援的 RAW）"
      : null;

  const clippedHigh = percentage(state.histogram?.clippedHigh ?? 0, state.histogram?.total ?? 0);
  const clippedLow = percentage(state.histogram?.clippedLow ?? 0, state.histogram?.total ?? 0);
  // Any channel at/above the highlight threshold: the single channel warnings
  // that used to be missed when the other two channels still held detail.
  const clippedAny = percentage(state.histogram?.clippedAny ?? 0, state.histogram?.total ?? 0);

  return (
    <section className="histogram" aria-label="直方圖">
      <div className="histogram__header">
        <span className="histogram__title">直方圖</span>
        <span className={`histogram__tier histogram__tier--${tier}`}>{tier === "full" ? "原圖" : "快速預覽"}</span>
        <span className="histogram__spacer" />
        <button
          type="button"
          className="histogram__close"
          onClick={onHide}
          aria-label="收合檢視面板"
          title="收合檢視面板 (H / I)"
        >
          ×
        </button>
      </div>

      <canvas ref={canvasRef} className="histogram__canvas" width={WIDTH} height={HEIGHT} />

      <div className="histogram__stats">
        <span className="histogram__high">高光溢出 {clippedHigh}%</span>
        <span className="histogram__low">陰影溢出 {clippedLow}%</span>
        <span className="histogram__spacer" />
        {state.analysing ? <span className="histogram__busy">分析中…</span> : null}
      </div>

      <div className="histogram__stats histogram__stats--secondary">
        <span className="histogram__single" title="任一通道 ≥ 253：包含純白與單一通道溢出">
          任一通道溢出 {clippedAny}%
        </span>
      </div>

      {raw.enabled ? (
        <section className="histogram__raw" aria-label="真 RAW 感測器直方圖">
          <div className="histogram__subheader">
            <span className="histogram__subtitle">真 RAW 感測器</span>
            {raw.data?.supported ? (
              <span className="histogram__tier">
                {raw.data.step}x{raw.data.step} 取樣
              </span>
            ) : null}
            <span className="histogram__spacer" />
            <button
              type="button"
              className="histogram__close"
              onClick={raw.onToggle}
              aria-label="關閉真 RAW 分析"
              title="關閉真 RAW 分析 (R)"
            >
              ×
            </button>
          </div>

          <canvas ref={sensorRef} className="histogram__canvas" width={WIDTH} height={HEIGHT} />

          {raw.loading ? <p className="histogram__busy">解碼 RAW 中…（約 0.4 - 1.5 秒）</p> : null}
          {raw.error ? <p className="histogram__error">{raw.error}</p> : null}
          {unsupportedNote ? <p className="histogram__error">{unsupportedNote}</p> : null}

          {view ? (
            <>
              <div className="histogram__ev">
                <input
                  type="range"
                  className="histogram__ev-slider"
                  min={MIN_EV}
                  max={MAX_EV}
                  step={0.1}
                  value={raw.ev}
                  onChange={(event) => raw.onEvChange(Number(event.target.value))}
                  onDoubleClick={() => raw.onEvChange(0)}
                  aria-label="曝光補償"
                  title="雙擊歸零"
                />
                <span className="histogram__ev-value">{formatEv(raw.ev)}</span>
              </div>

              <div className="histogram__stats histogram__stats--secondary">
                <span className="histogram__high">R {formatPercent(redClip)}</span>
                <span className="histogram__green">G {formatPercent(greenClip)}</span>
                <span className="histogram__low">B {formatPercent(blueClip)}</span>
                <span className="histogram__spacer" />
                <span className="histogram__headroom" title="0.1% 像素觸白前還能加的曝光">
                  可加 {headroom.toFixed(1)} EV
                </span>
              </div>

              {sampleNote ? <p className="histogram__note">{sampleNote}</p> : null}
            </>
          ) : null}
        </section>
      ) : (
        <button
          type="button"
          className="histogram__raw-toggle"
          onClick={raw.onToggle}
          title="解碼感測器原始資料 (R)"
        >
          真 RAW 感測器分析 (R)
        </button>
      )}

      {state.error ? <p className="histogram__error">{state.error}</p> : null}
    </section>
  );
}
