import { useEffect, useRef } from "react";

import { percentage, type HistogramData } from "../analysisMath";
import type { AnalysisState } from "../hooks/useImageAnalysis";

interface HistogramPanelProps {
  state: AnalysisState;
  tier: "fast" | "full";
  onHide: () => void;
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

/** RGB + luma histogram that sits at the top of the inspector sidebar. */
export function HistogramPanel({ state, tier, onHide }: HistogramPanelProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas) drawHistogram(canvas, state.histogram);
  }, [state.histogram]);

  const clippedHigh = percentage(state.histogram?.clippedHigh ?? 0, state.histogram?.total ?? 0);
  const clippedLow = percentage(state.histogram?.clippedLow ?? 0, state.histogram?.total ?? 0);
  // Any channel at/above the highlight threshold: the single channel warnings
  // that used to be missed when the other two channels still held detail.
  const clippedAny = percentage(state.histogram?.clippedAny ?? 0, state.histogram?.total ?? 0);

  return (
    <aside className="histogram" aria-label="直方圖">
      <header className="histogram__header">
        <span className="histogram__title">直方圖</span>
        <span className={`histogram__tier histogram__tier--${tier}`}>{tier === "full" ? "原圖" : "預覽"}</span>
        <span className="histogram__spacer" />
        <button type="button" className="histogram__close" onClick={onHide} title="收合檢視面板 (H)">
          ×
        </button>
      </header>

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

      {state.error ? <p className="histogram__error">{state.error}</p> : null}
    </aside>
  );
}
