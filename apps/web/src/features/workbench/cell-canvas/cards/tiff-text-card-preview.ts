/**
 * The static (non-live) picture a `tiff-text` card paints: which scan, and
 * which crop of it. Pure on purpose — the card component and its tests share
 * this module, and it imports no React.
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

/** Longest side of the cropped PNG the card asks for. */
const CARD_REGION_MAX_EDGE = 512;

/** `TiffPixelWindow` in the plugin: the area of the page a detector was pointed at. */
export type TiffTextCardWindow = {
  readonly page: number;
  readonly col: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
};

/** What the static card needs from a `tiff-text` payload. */
export type TiffTextCardPayload = {
  /** The preprocessed raster the detection ran on, when the payload carries one. */
  readonly rasterId?: string;
  /** The original scan the regions name as their source. */
  readonly sourceId?: string;
  readonly window?: TiffTextCardWindow | null;
};

function record(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function nonNegativeInteger(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    return null;
  }
  return value;
}

function idOf(value: unknown): string | undefined {
  const id = record(value)?.artifact_id;
  return typeof id === "string" && id ? id : undefined;
}

function windowOf(value: unknown): TiffTextCardWindow | null {
  const window = record(value);
  if (!window) return null;
  const page = nonNegativeInteger(window.page);
  const col = nonNegativeInteger(window.col);
  const row = nonNegativeInteger(window.row);
  const width = nonNegativeInteger(window.width);
  const height = nonNegativeInteger(window.height);
  if (
    page === null ||
    col === null ||
    row === null ||
    width === null ||
    height === null
  ) {
    return null;
  }
  return { page, col, row, width, height };
}

/**
 * Read the scan ids and window out of a stored `ocr.tiff_text_regions@1` /
 * `ocr.tiff_recognized_text@1` payload. Missing pieces come back undefined, so
 * the caller falls back to the wired scan and the whole-sheet thumbnail.
 */
export function readTiffTextCardPayload(
  raw: unknown,
): TiffTextCardPayload | null {
  const payload = record(raw);
  if (!payload) return null;
  return {
    rasterId: idOf(payload.raster),
    sourceId: idOf(payload.source),
    window: windowOf(payload.window),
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
  if (
    window &&
    window.width > 0 &&
    window.height > 0 &&
    window.width * window.height <= SOURCE_REGION_MAX_PIXELS
  ) {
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
