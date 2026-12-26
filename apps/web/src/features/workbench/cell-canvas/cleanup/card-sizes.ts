/** The size each kind of card is worth, before anything is arranged. */
import type { NodeSpec } from "@/lib/api";

import {
  COLLECTION_OPERATOR_ID,
  isCollectionSpec,
} from "../../authoring/collection-spec";
import type { AuthoredGraphNode } from "../../authoring/graph-document";
import {
  serializeNodeLayout,
  type SavedNodeLayout,
  type WorkflowNodeLayout,
} from "../../authoring/node-layout";
import type { ArtifactPreviewKind } from "../cell-contracts";
import { CELL_SIZE } from "../cell-model";
import type { CellCleanupCardSizePreset } from "./contract";

/** The decoded pixels of a card's picture, when it has one. */
type NaturalSize = { width: number; height: number };

/** An appendix the author opened stays, but never taller than six cells. */
const MAX_CANONICAL_APPENDIX_PX = 6 * CELL_SIZE;

const TIFF_WIDTH_PX = 16 * CELL_SIZE;
/** A picture with no pixels yet falls back to a 4:3-ish plate, 400 × 350. */
const TIFF_FALLBACK_HEIGHT_PX = 14 * CELL_SIZE;
const TABLE_WIDTH_PX = 20 * CELL_SIZE;
const TABLE_HEIGHT_PX = 12 * CELL_SIZE;
const MAP_WIDTH_PX = 18 * CELL_SIZE;
const MAP_HEIGHT_PX = 14 * CELL_SIZE;
const PROSE_WIDTH_PX = 16 * CELL_SIZE;
const PROSE_HEIGHT_PX = 12 * CELL_SIZE;
const SCALAR_WIDTH_PX = 10 * CELL_SIZE;
const SCALAR_HEIGHT_PX = 5 * CELL_SIZE;
const FILE_WIDTH_PX = 8 * CELL_SIZE;
const FILE_HEIGHT_PX = 4 * CELL_SIZE;
/** Short scalars a compact card holds whole. */
const COMPACT_SCALAR_TYPES: ReadonlySet<string> = new Set([
  "scalar.integer",
  "scalar.number",
  "scalar.boolean",
]);

export interface CardSizeProfile {
  readonly maxAppendixPx: number;
  readonly tiffWidthPx: number;
  readonly tiffFallbackHeightPx: number;
  readonly tableWidthPx: number;
  readonly tableHeightPx: number;
  readonly mapWidthPx: number;
  readonly mapHeightPx: number;
  readonly proseWidthPx: number;
  readonly proseHeightPx: number;
  readonly scalarWidthPx: number;
  readonly scalarHeightPx: number;
  readonly fileWidthPx: number;
  readonly fileHeightPx: number;
}

export const CARD_SIZE_PROFILES: Record<
  CellCleanupCardSizePreset,
  CardSizeProfile
> = {
  compact: {
    maxAppendixPx: 4 * CELL_SIZE,
    tiffWidthPx: 12 * CELL_SIZE,
    tiffFallbackHeightPx: 10 * CELL_SIZE,
    tableWidthPx: 16 * CELL_SIZE,
    tableHeightPx: 10 * CELL_SIZE,
    mapWidthPx: 14 * CELL_SIZE,
    mapHeightPx: 11 * CELL_SIZE,
    proseWidthPx: 12 * CELL_SIZE,
    proseHeightPx: 9 * CELL_SIZE,
    scalarWidthPx: 8 * CELL_SIZE,
    scalarHeightPx: 4 * CELL_SIZE,
    fileWidthPx: 8 * CELL_SIZE,
    fileHeightPx: 4 * CELL_SIZE,
  },
  default: {
    maxAppendixPx: MAX_CANONICAL_APPENDIX_PX,
    tiffWidthPx: TIFF_WIDTH_PX,
    tiffFallbackHeightPx: TIFF_FALLBACK_HEIGHT_PX,
    tableWidthPx: TABLE_WIDTH_PX,
    tableHeightPx: TABLE_HEIGHT_PX,
    mapWidthPx: MAP_WIDTH_PX,
    mapHeightPx: MAP_HEIGHT_PX,
    proseWidthPx: PROSE_WIDTH_PX,
    proseHeightPx: PROSE_HEIGHT_PX,
    scalarWidthPx: SCALAR_WIDTH_PX,
    scalarHeightPx: SCALAR_HEIGHT_PX,
    fileWidthPx: FILE_WIDTH_PX,
    fileHeightPx: FILE_HEIGHT_PX,
  },
  roomy: {
    maxAppendixPx: 8 * CELL_SIZE,
    tiffWidthPx: 20 * CELL_SIZE,
    tiffFallbackHeightPx: 17 * CELL_SIZE,
    tableWidthPx: 24 * CELL_SIZE,
    tableHeightPx: 15 * CELL_SIZE,
    mapWidthPx: 22 * CELL_SIZE,
    mapHeightPx: 17 * CELL_SIZE,
    proseWidthPx: 20 * CELL_SIZE,
    proseHeightPx: 15 * CELL_SIZE,
    scalarWidthPx: 12 * CELL_SIZE,
    scalarHeightPx: 6 * CELL_SIZE,
    fileWidthPx: 10 * CELL_SIZE,
    fileHeightPx: 4 * CELL_SIZE,
  },
};

/**
 * The layout a node is worth after cleanup: the standard 300px card with a band
 * that fits its own ports, keeping only an appendix the author opened.
 *
 * The appendix is a choice; width and body height are what the drag handle left
 * behind. A collection sizes itself from its members, so it keeps no layout.
 */
export function canonicalNodeLayout(
  node: AuthoredGraphNode,
  spec: NodeSpec | null | undefined,
  profile: CardSizeProfile,
): SavedNodeLayout | null {
  if (isCollectionSpec(spec) || node.operator_id === COLLECTION_OPERATOR_ID) {
    return null;
  }
  const appendixHeight = node.layout?.appendix_height;
  if (appendixHeight === null || appendixHeight === undefined) return null;
  if (appendixHeight <= 0) return null;
  return serializeNodeLayout({
    appendixHeight: Math.min(appendixHeight, profile.maxAppendixPx),
  });
}

/**
 * The size an artifact card is worth for the kind of thing it shows.
 *
 * A picture keeps its own aspect: the width is set and the height left unset so
 * the adapter fits the plate to the picture it paints. A table, a map and a
 * page of prose each get the shape they need to show a first screen of
 * themselves, and a file card is a chip, not a preview.
 */
export function canonicalCardLayout(
  previewKind: ArtifactPreviewKind | null,
  artifactTypeId: string,
  wiredTiff: boolean,
  natural: NaturalSize | null | undefined,
  profile: CardSizeProfile,
): WorkflowNodeLayout | null {
  const hasPicture = !!natural && natural.width > 0 && natural.height > 0;
  switch (previewKind) {
    case "tiff-text":
      return hasPicture
        ? { width: profile.tiffWidthPx }
        : {
            width: profile.tiffWidthPx,
            bodyHeight: profile.tiffFallbackHeightPx,
          };
    case "tiff":
      if (!wiredTiff) return null;
      return hasPicture
        ? { width: profile.tiffWidthPx }
        : {
            width: profile.tiffWidthPx,
            bodyHeight: profile.tiffFallbackHeightPx,
          };
    case "image":
      // No width either: the card opens at ten cells and auto-fits the picture.
      return null;
    case "pdf":
      // A document page reads like a scan page: the TIFF width and a page-shaped
      // body, since the page raster arrives after the card is placed.
      return {
        width: profile.tiffWidthPx,
        bodyHeight: profile.tiffFallbackHeightPx,
      };
    case "table":
      return { width: profile.tableWidthPx, bodyHeight: profile.tableHeightPx };
    case "map":
      return { width: profile.mapWidthPx, bodyHeight: profile.mapHeightPx };
    case "markdown":
    case "html-page":
      return { width: profile.proseWidthPx, bodyHeight: profile.proseHeightPx };
    case "text":
      return COMPACT_SCALAR_TYPES.has(artifactTypeId)
        ? { width: profile.scalarWidthPx, bodyHeight: profile.scalarHeightPx }
        : { width: profile.proseWidthPx, bodyHeight: profile.proseHeightPx };
    case "file":
      return { width: profile.fileWidthPx, bodyHeight: profile.fileHeightPx };
    case "eval-result":
      return { width: profile.proseWidthPx, bodyHeight: profile.proseHeightPx };
    case "eval-summary":
    case "eval-comparison":
      return { width: profile.tableWidthPx, bodyHeight: profile.tableHeightPx };
    case null:
      return null;
  }
}
