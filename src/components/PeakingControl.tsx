import { useEffect, useRef, useState, type CSSProperties } from "react";

import { PEAKING_COLOURS, type PeakingColor, type PeakingSensitivity } from "../analysisMath";

interface PeakingControlProps {
  active: boolean;
  disabled: boolean;
  color: PeakingColor;
  sensitivity: PeakingSensitivity;
  onToggle: () => void;
  onColorChange: (color: PeakingColor) => void;
  onSensitivityChange: (sensitivity: PeakingSensitivity) => void;
}

const PEAKING_TITLES: Record<PeakingColor, string> = {
  red: "紅色峰值",
  green: "綠色峰值",
  blue: "藍色峰值",
};

const PEAKING_SWATCHES = (["red", "green", "blue"] as const).map((value) => {
  const [red, green, blue] = PEAKING_COLOURS[value];
  return { value, colour: `rgb(${red}, ${green}, ${blue})`, title: PEAKING_TITLES[value] };
});

const PEAKING_LEVELS: { value: PeakingSensitivity; label: string }[] = [
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
];

/**
 * Split toolbar control for focus peaking: left half toggles the overlay (`P`)
 * with zero toolbar layout shift, while the right caret opens a compact
 * floating popover for colour and sensitivity.
 */
export function PeakingControl({
  active,
  disabled,
  color,
  sensitivity,
  onToggle,
  onColorChange,
  onSensitivityChange,
}: PeakingControlProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const caretRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (disabled && open) setOpen(false);
  }, [disabled, open]);

  useEffect(() => {
    if (!open) return undefined;

    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };

    // Capture phase stops Escape before App's global reset/exit listener runs.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        caretRef.current?.focus();
      }
    };

    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  const activeColour = PEAKING_SWATCHES.find((item) => item.value === color)?.colour ?? PEAKING_SWATCHES[0].colour;

  return (
    <div className={`peaking-split${active ? " is-on" : ""}`} ref={rootRef}>
      <button
        type="button"
        className={`peaking-split__main${active ? " is-on" : ""}`}
        disabled={disabled}
        aria-pressed={active}
        title="峰值對焦：以邊緣高亮輔助手動對焦 (P)"
        onClick={onToggle}
      >
        {active ? (
          <span className="peaking-split__dot" style={{ backgroundColor: activeColour }} aria-hidden="true" />
        ) : null}
        峰值對焦<span className="toggle__key"> (P)</span>
      </button>

      <button
        ref={caretRef}
        type="button"
        className={`peaking-split__caret${active ? " is-on" : ""}`}
        disabled={disabled}
        aria-label="峰值對焦設定"
        aria-haspopup="true"
        aria-expanded={open}
        title="調整峰值對焦顏色與靈敏度"
        onClick={() => setOpen((current) => !current)}
      >
        ▾
      </button>

      {open ? (
        <div className="peaking-popover" role="group" aria-label="峰值對焦設定">
          <div className="peaking-popover__row">
            <span className="peaking-popover__label">顏色</span>
            <div className="peaking-popover__options">
              {PEAKING_SWATCHES.map((swatch) => (
                <button
                  key={swatch.value}
                  type="button"
                  className={`peaking-swatch${color === swatch.value ? " is-active" : ""}`}
                  style={{ "--swatch-color": swatch.colour } as CSSProperties}
                  title={swatch.title}
                  aria-label={swatch.title}
                  aria-pressed={color === swatch.value}
                  onClick={() => {
                    onColorChange(swatch.value);
                    if (!active) onToggle();
                  }}
                />
              ))}
            </div>
          </div>

          <div className="peaking-popover__row">
            <span className="peaking-popover__label">靈敏度</span>
            <div className="peaking-popover__options">
              {PEAKING_LEVELS.map((level) => (
                <button
                  key={level.value}
                  type="button"
                  className={`peaking-level${sensitivity === level.value ? " is-active" : ""}`}
                  aria-pressed={sensitivity === level.value}
                  onClick={() => {
                    onSensitivityChange(level.value);
                    if (!active) onToggle();
                  }}
                >
                  {level.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
