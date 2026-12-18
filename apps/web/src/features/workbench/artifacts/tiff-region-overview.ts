import type OpenSeadragon from "openseadragon";
import type { PixelPolygon } from "./tiff-reading-label";

/**
 * Region outlines as page-space paths, in batches. A single compound path
 * with thousands of subpaths can take a full frame just to tessellate, so the
 * outlines are split into smaller paths that are reused across redraws.
 */
export function regionOutlinePaths(
  polygons: readonly PixelPolygon[],
): Path2D[] {
  const paths: Path2D[] = [];
  const batchSize = 64;
  for (let start = 0; start < polygons.length; start += batchSize) {
    const path = new Path2D();
    for (const points of polygons.slice(start, start + batchSize)) {
      const first = points[0];
      if (!first) continue;
      path.moveTo(first[0], first[1]);
      for (let i = 1; i < points.length; i++) {
        const point = points[i];
        if (point) path.lineTo(point[0], point[1]);
      }
      path.closePath();
    }
    paths.push(path);
  }
  return paths;
}

/**
 * Paint outlines in the detection colours. The context's transform maps page
 * pixels to bitmap pixels; `pageUnitsPerBitmapPixel` keeps the stroke width
 * fixed on screen whatever that scale is.
 */
export function drawRegionOutlines(
  ctx: CanvasRenderingContext2D,
  paths: readonly Path2D[],
  pageUnitsPerBitmapPixel: number,
) {
  ctx.fillStyle = "rgba(255,215,0,0.2)";
  ctx.strokeStyle = "darkorange";
  ctx.lineWidth = 2 * pageUnitsPerBitmapPixel;
  for (const path of paths) {
    ctx.fill(path);
    ctx.stroke(path);
  }
}

/**
 * Size a canvas's bitmap to its CSS box at the display's pixel density, so
 * outlines stay sharp on a Retina screen. Returns the density, or null when
 * the canvas has no box yet.
 */
export function fitCanvasBitmap(
  canvas: HTMLCanvasElement,
  width: number,
  height: number,
): number | null {
  if (width <= 0 || height <= 0) return null;
  const density = window.devicePixelRatio || 1;
  const bitmapWidth = Math.round(width * density);
  const bitmapHeight = Math.round(height * density);
  if (canvas.width !== bitmapWidth) canvas.width = bitmapWidth;
  if (canvas.height !== bitmapHeight) canvas.height = bitmapHeight;
  return density;
}

/**
 * A dense, idle card only needs the outlines. Keep page-space paths
 * and a viewer-sized bitmap even for a gigapixel sheet. Canvas zoom scales
 * the bitmap with the card. Only the scan's own camera needs a new drawing.
 */
export function mountRegionOverview(
  viewer: OpenSeadragon.Viewer,
  image: OpenSeadragon.TiledImage,
  polygons: readonly PixelPolygon[],
  recognized: boolean,
) {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const paths = regionOutlinePaths(polygons);
  canvas.style.cssText =
    "position:absolute;inset:0;width:100%;height:100%;pointer-events:none";
  canvas.setAttribute("role", "img");
  canvas.setAttribute(
    "aria-label",
    `${polygons.length} ${recognized ? "recognized" : "detected"} text regions`,
  );

  const draw = () => {
    const size = viewer.viewport.getContainerSize();
    const density = fitCanvasBitmap(canvas, size.x, size.y);
    if (density === null) return;
    const bounds = image.viewportToImageRectangle(
      viewer.viewport.getBounds(true),
      true,
    );
    const scale = (size.x / bounds.width) * density;
    ctx.resetTransform();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(scale, 0, 0, scale, -bounds.x * scale, -bounds.y * scale);
    drawRegionOutlines(ctx, paths, density / scale);
  };
  draw();
  viewer.canvas.append(canvas);
  viewer.addHandler("viewport-change", draw);
  viewer.addHandler("resize", draw);
  return () => {
    viewer.removeHandler("viewport-change", draw);
    viewer.removeHandler("resize", draw);
    canvas.remove();
  };
}
