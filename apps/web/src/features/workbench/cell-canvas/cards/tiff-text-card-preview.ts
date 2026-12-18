/**
 * The static (settled) picture a `tiff-text` card paints: which scan, which
 * crop of it, and where its regions fall on that picture. Pure on purpose —
 * the card component and its tests share this module, and it imports no
 * React.
 */
import {
  imagePath,
  imageThumbnailUrl,
  sourceRegionUrl,
} from "@/lib/api/images";

/**
 * Windows up to this many pixels are served as one cropped PNG
 * (`/source/region`), not as a whole-sheet thumbnail — the route's own limit.
 */
export const SOURCE_REGION_MAX_PIXELS = 1_000_000;

/**
 * Longest side of the cropped PNG the card asks for: the route's maximum, so
 * a settled card stays sharp on a Retina screen when the canvas is zoomed in.
 */
const CARD_REGION_MAX_EDGE = 1024;

/** `TiffPixelWindow` in the plugin: the area of the page a detector was pointed at. */
export type TiffTextCardWindow = {
  readonly page: number;
  readonly col: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
};

/** A rectangle in page pixels. */
export type PageRect = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

/** Whether the card shows this window as a crop of exactly that window. */
function servedAsCrop(window: TiffTextCardWindow): boolean {
  return (
    window.width > 0 &&
    window.height > 0 &&
    window.width * window.height <= SOURCE_REGION_MAX_PIXELS
  );
}

/**
 * The page rectangle the card's picture shows, for drawing regions over it:
 * the window itself when it is served as a crop, the whole page when the card
 * shows the thumbnail and the page's size is known, otherwise null.
 */
export function tiffTextCardPictureRect(
  window: TiffTextCardWindow | null | undefined,
  pageSize: { readonly width: number; readonly height: number } | null,
): PageRect | null {
  if (window && servedAsCrop(window)) {
    return {
      x: window.col,
      y: window.row,
      width: window.width,
      height: window.height,
    };
  }
  if (!pageSize || pageSize.width <= 0 || pageSize.height <= 0) return null;
  return { x: 0, y: 0, width: pageSize.width, height: pageSize.height };
}

/**
 * The transform that lays a page rectangle over a box the way
 * `object-fit: cover` lays its picture: scaled to fill, centred, overflow
 * cut. `box = page * scale + offset`.
 */
export function coverTransform(
  rect: PageRect,
  box: { readonly width: number; readonly height: number },
): { scale: number; x: number; y: number } {
  const scale = Math.max(box.width / rect.width, box.height / rect.height);
  return {
    scale,
    x: (box.width - rect.width * scale) / 2 - rect.x * scale,
    y: (box.height - rect.height * scale) / 2 - rect.y * scale,
  };
}

/**
 * The static card's picture for a TIFF-text artifact. A small window
 * (`width * height <= 1_000_000`) is served as a single cropped PNG of the
 * scan the detection ran on — `raster` when the payload has one, else
 * `source` — so a 780×682 detection card no longer shows the entire
 * 158k×168k sheet. Larger windows and missing windows fall back to the
 * scan's thumbnail.
 */
export function tiffTextCardImageUrl(args: {
  workspaceId: string;
  scanId: string;
  window?: TiffTextCardWindow | null;
}): string {
  const { workspaceId, scanId, window } = args;
  if (window && servedAsCrop(window)) {
    return sourceRegionUrl(workspaceId, scanId, {
      x: window.col,
      y: window.row,
      width: window.width,
      height: window.height,
      page: window.page,
      maxEdge: CARD_REGION_MAX_EDGE,
    });
  }
  return imageThumbnailUrl(imagePath(workspaceId, scanId), window?.page ?? 0);
}
