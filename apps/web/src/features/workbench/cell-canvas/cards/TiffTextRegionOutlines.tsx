"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import type { PixelPolygon } from "../../artifacts/tiff-reading-label";
import {
  drawRegionOutlines,
  fitCanvasBitmap,
  regionOutlinePaths,
} from "../../artifacts/tiff-region-overview";
import { containTransform, type PageRect } from "./tiff-text-card-preview";

const s = stylex.create({
  canvas: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    pointerEvents: "none",
  },
});

/**
 * A settled card's region outlines, painted once onto one canvas over its
 * scan picture. The picture fits the plate like `object-fit: contain`, so the
 * outlines are laid with the same transform. Canvas zoom scales the bitmap
 * with the card; only a new result or a resized plate draws again.
 */
export function TiffTextRegionOutlines({
  polygons,
  picture,
  recognized,
}: {
  polygons: readonly PixelPolygon[];
  /** The page rectangle the picture under the canvas shows. */
  picture: PageRect;
  recognized: boolean;
}) {
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const paths = React.useMemo(() => regionOutlinePaths(polygons), [polygons]);
  const { x, y, width, height } = picture;

  React.useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const draw = () => {
      const box = { width: canvas.clientWidth, height: canvas.clientHeight };
      const density = fitCanvasBitmap(canvas, box.width, box.height);
      if (density === null) return;
      const fit = containTransform({ x, y, width, height }, box);
      const scale = fit.scale * density;
      ctx.resetTransform();
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(scale, 0, 0, scale, fit.x * density, fit.y * density);
      drawRegionOutlines(ctx, paths, density / scale);
    };
    draw();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [paths, x, y, width, height]);

  return (
    <canvas
      ref={canvasRef}
      role="img"
      aria-label={`${polygons.length} ${recognized ? "recognized" : "detected"} text regions`}
      data-tiff-region-outlines="true"
      {...stylex.props(s.canvas)}
    />
  );
}
