import { useEffect, useRef } from "react";

import type { AnalysisMask } from "../hooks/useImageAnalysis";

/** Which analysis layer this canvas paints. */
export type MaskKind = "clipping" | "peaking";

interface AnalysisMaskOverlayProps {
  mask: AnalysisMask;
  kind: MaskKind;
}

/**
 * Paints one analysis overlay inside the same transformed stage as the photo.
 *
 * Because it is a sibling of the image with `width/height: 100%`, the canvas
 * inherits the exact same GPU transform (`translate3d + scale + rotate`), so
 * zooming and panning need no extra JavaScript and can never drift out of
 * alignment. `pointer-events: none` keeps the viewer interactive.
 */
export function AnalysisMaskOverlay({ mask, kind }: AnalysisMaskOverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const context = canvas.getContext("2d");
    if (!context) return;

    context.clearRect(0, 0, canvas.width, canvas.height);
    context.drawImage(mask.bitmap, 0, 0);
  }, [mask]);

  return (
    <canvas
      ref={canvasRef}
      className={`viewer__mask viewer__${kind}`}
      width={mask.width}
      height={mask.height}
      aria-hidden="true"
    />
  );
}
