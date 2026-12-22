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

/** Both single PNGs and tiled previews start in page coordinates. */
export function tiffTextCardPictureRect(
  window: TiffTextCardWindow | null | undefined,
): PageRect | null {
  if (window && window.width > 0 && window.height > 0) {
    return {
      x: window.col,
      y: window.row,
      width: window.width,
      height: window.height,
    };
  }
  return null;
}

/**
 * The transform that lays a page rectangle over a box the way
 * `object-fit: contain` lays its picture: scaled to fit and centred. `box = page * scale + offset`.
 */
export function containTransform(
  rect: PageRect,
  box: { readonly width: number; readonly height: number },
): { scale: number; x: number; y: number } {
  const scale = Math.min(box.width / rect.width, box.height / rect.height);
  return {
    scale,
    x: (box.width - rect.width * scale) / 2 - rect.x * scale,
    y: (box.height - rect.height * scale) / 2 - rect.y * scale,
  };
}

/** A null URL means the window needs pyramid tiles instead of a single PNG. */
export function tiffTextCardImageUrl(args: {
  workspaceId: string;
  scanId: string;
  window?: TiffTextCardWindow | null;
  /** Longest side of the crop; less for a card drawn small. */
  maxEdge?: number;
}): string | null {
  const { workspaceId, scanId, window, maxEdge = CARD_REGION_MAX_EDGE } = args;
  if (window && window.width > 0 && window.height > 0) {
    if (window.width * window.height > SOURCE_REGION_MAX_PIXELS) return null;
    return sourceRegionUrl(workspaceId, scanId, {
      x: window.col,
      y: window.row,
      width: window.width,
      height: window.height,
      page: window.page,
      maxEdge,
    });
  }
  return imageThumbnailUrl(imagePath(workspaceId, scanId), window?.page ?? 0);
}
