/** Canonical Adobe label names plus their UI colour and Chinese title. */
export const COLOR_LABELS = [
  { name: "Red", colour: "#e5484d", title: "紅色" },
  { name: "Yellow", colour: "#e2b53e", title: "黃色" },
  { name: "Green", colour: "#46a758", title: "綠色" },
  { name: "Blue", colour: "#3b82f6", title: "藍色" },
] as const;

function findColour(name: string | null) {
  if (!name) return undefined;
  const lower = name.trim().toLowerCase();
  return COLOR_LABELS.find((entry) => entry.name.toLowerCase() === lower);
}

export function labelColour(name: string | null): string | undefined {
  return findColour(name)?.colour;
}

export function labelTitle(name: string | null): string | undefined {
  return findColour(name)?.title;
}

interface ColorLabelPickerProps {
  label: string | null;
  /** When provided the dots become clickable; clicking the active dot clears it. */
  onChange?: (label: string | null) => void;
  size?: "sm" | "lg";
}

export function ColorLabelPicker({ label, onChange, size = "sm" }: ColorLabelPickerProps) {
  const activeCanonical = findColour(label)?.name ?? null;

  return (
    <span className={`labels labels--${size}`} role="group" aria-label="顏色標籤">
      {COLOR_LABELS.map((entry) => {
        const active = entry.name === activeCanonical;
        const className = [
          "labels__dot",
          active ? "is-active" : "",
          onChange ? "is-interactive" : "",
        ]
          .filter(Boolean)
          .join(" ");
        const swatch = (
          <span className="labels__swatch" style={{ backgroundColor: entry.colour }} aria-hidden="true" />
        );

        if (!onChange) {
          return (
            <span key={entry.name} className={className} title={entry.title} aria-hidden="true">
              {swatch}
            </span>
          );
        }

        return (
          <button
            key={entry.name}
            type="button"
            className={className}
            title={active ? `清除${entry.title}` : entry.title}
            aria-label={entry.title}
            aria-pressed={active}
            onClick={() => onChange(active ? null : entry.name)}
          >
            {swatch}
          </button>
        );
      })}
    </span>
  );
}
