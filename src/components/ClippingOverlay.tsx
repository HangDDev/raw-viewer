import { useEffect, useRef } from "react";

import type { AnalysisMask } from "../hooks/useImageAnalysis";

interface ClippingOverlayProps {
  mask: AnalysisMask;
}

/**
 * Paints the clipping mask inside the same transformed stage as the photo.
 *
 * Because it is a sibling of the image with `width/height: 100%`, the mask
 * inherits the exact same GPU transform - zooming and panning need no extra
 * JavaScript and can never drift out of alignment.
 */
export function ClippingOverlay({ mask }: ClippingOverlayProps) {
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
      className="viewer__clipping"
      width={mask.width}
      height={mask.height}
      aria-hidden="true"
    />
  );
}
