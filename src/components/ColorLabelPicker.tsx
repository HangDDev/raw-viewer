/** Canonical Adobe label names plus their UI colour and Chinese title. */
export const COLOR_LABELS = [
  { name: "Red", colour: "#e5484d", title: "紅色" },
  { name: "Yellow", colour: "#e2b53e", title: "黃色" },
  { name: "Green", colour: "#46a758", title: "綠色" },
  { name: "Blue", colour: "#3b82f6", title: "藍色" },
] as const;

export function labelColour(name: string | null): string | undefined {
  return COLOR_LABELS.find((entry) => entry.name === name)?.colour;
}

export function labelTitle(name: string | null): string | undefined {
  return COLOR_LABELS.find((entry) => entry.name === name)?.title;
}

interface ColorLabelPickerProps {
  label: string | null;
  /** When provided the dots become clickable; clicking the active dot clears it. */
  onChange?: (label: string | null) => void;
  size?: "sm" | "lg";
}

export function ColorLabelPicker({ label, onChange, size = "sm" }: ColorLabelPickerProps) {
  return (
    <span className={`labels labels--${size}`} role="group" aria-label="顏色標籤">
      {COLOR_LABELS.map((entry) => {
        const active = entry.name === label;
        const className = [
          "labels__dot",
          active ? "is-active" : "",
          onChange ? "is-interactive" : "",
        ]
          .filter(Boolean)
          .join(" ");
        const style = { backgroundColor: entry.colour };

        if (!onChange) {
          return <span key={entry.name} className={className} style={style} title={entry.title} aria-hidden="true" />;
        }

        return (
          <button
            key={entry.name}
            type="button"
            className={className}
            style={style}
            title={active ? `清除${entry.title}` : entry.title}
            aria-label={entry.title}
            onClick={() => onChange(active ? null : entry.name)}
          />
        );
      })}
    </span>
  );
}
