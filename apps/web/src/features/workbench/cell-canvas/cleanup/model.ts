/**
 * What the Smart Layout reads and returns, in whole grid cells.
 *
 * This folder is the Web half of `grafy_core/layout/`, module by module and
 * under the same names. Both answer `libs/core/tests/unit/fixtures/
 * compound_layout.json`, so Tidy up and MCP's `arrange_canvas` agree. Change the
 * two together. The model knows boxes, wires and frames, never a document.
 */
import { FRAME_HEADER, FRAME_PADDING } from "../../authoring/graph-frames";
import { CELL_SIZE } from "../cell-model";

export const FRAME_PADDING_CELLS = FRAME_PADDING / CELL_SIZE;
export const FRAME_HEADER_CELLS = FRAME_HEADER / CELL_SIZE;
/** An empty frame has no members to wrap, so it is drawn this large. */
export const EMPTY_FRAME_WIDTH_CELLS = 16;
export const EMPTY_FRAME_HEIGHT_CELLS = 8;

export type LayoutItemKind = "node" | "card" | "note";
export type LayoutEdgeKind =
  "data" | "origin" | "output_card" | "binding" | "companion";

export interface LayoutPoint {
  readonly col: number;
  readonly row: number;
}

export interface LayoutRect extends LayoutPoint {
  readonly width: number;
  readonly height: number;
}

/** One box on the canvas. `pinned` keeps it at its original cell. */
export interface LayoutItem {
  readonly id: string;
  readonly kind: LayoutItemKind;
  readonly widthCells: number;
  readonly heightCells: number;
  readonly groupId: string | null;
  readonly serviceProvider: boolean;
  readonly origCol: number;
  readonly origRow: number;
  readonly pinned: boolean;
}

/** A directed wire. Port rows count from the top of each box. */
export interface LayoutEdge {
  readonly sourceId: string;
  readonly targetId: string;
  readonly sourcePortRow: number;
  readonly targetPortRow: number;
  readonly kind: LayoutEdgeKind;
}

/**
 * A frame drawn around the items that name it in `groupId`.
 *
 * `emptyCol` and `emptyRow` say where the frame stands now. Only an empty frame
 * needs them, and there the minimum size is its whole size. A frame with members
 * always wraps them.
 */
export interface LayoutGroup {
  readonly id: string;
  /** A numbered title can order otherwise independent frames. */
  readonly name?: string;
  readonly emptyCol: number | null;
  readonly emptyRow: number | null;
  readonly minWidthCells: number;
  readonly minHeightCells: number;
}

/** Lays out one connected flow and returns the cells of its boxes. */
export type LayOutPart = (
  items: readonly LayoutItem[],
  edges: readonly LayoutEdge[],
  params: LayoutParams,
) => ReadonlyMap<string, LayoutPoint>;

/** Every distance in cells. */
export interface LayoutParams {
  readonly columnGapCells: number;
  readonly laneGapCells: number;
  readonly stackGapCells: number;
  readonly componentGapCells: number;
  readonly parkedGapCells: number;
  readonly parkedWidthCells: number;
  readonly groupGapCells: number;
  readonly framePaddingCells: number;
  readonly frameHeaderCells: number;
  readonly noteReachCells: number;
  readonly noteGapCells: number;
  readonly tuckProviders: boolean;
  /**
   * Web only: another way to lay out the boxes of one connected flow, for the
   * layouts a person can choose besides Flow. Core has only Flow, the default.
   */
  readonly layOutPart?: LayOutPart;
}

export const DEFAULT_LAYOUT_PARAMS: LayoutParams = {
  columnGapCells: 4,
  laneGapCells: 2,
  stackGapCells: 2,
  componentGapCells: 5,
  parkedGapCells: 3,
  parkedWidthCells: 72,
  groupGapCells: 6,
  framePaddingCells: FRAME_PADDING_CELLS,
  frameHeaderCells: FRAME_HEADER_CELLS,
  noteReachCells: 12,
  noteGapCells: 1,
  tuckProviders: true,
};

/** New top-left cells, and the outer box of every frame they are in. */
export interface LayoutResult {
  readonly positions: ReadonlyMap<string, LayoutPoint>;
  readonly frames: ReadonlyMap<string, LayoutRect>;
}

// --- Building the values, with the defaults Core has -------------------------

export function layoutItem(
  item: Pick<LayoutItem, "id" | "kind" | "widthCells" | "heightCells"> &
    Partial<LayoutItem>,
): LayoutItem {
  if (item.widthCells < 1 || item.heightCells < 1)
    throw new Error(`Layout item '${item.id}' must cover at least one cell`);
  return {
    groupId: null,
    serviceProvider: false,
    origCol: 0,
    origRow: 0,
    pinned: false,
    ...item,
  };
}

export function layoutEdge(
  edge: Pick<LayoutEdge, "sourceId" | "targetId"> & Partial<LayoutEdge>,
): LayoutEdge {
  return { sourcePortRow: 0, targetPortRow: 0, kind: "data", ...edge };
}

export function layoutGroup(
  group: Pick<LayoutGroup, "id"> & Partial<LayoutGroup>,
): LayoutGroup {
  return {
    emptyCol: null,
    emptyRow: null,
    minWidthCells: EMPTY_FRAME_WIDTH_CELLS,
    minHeightCells: EMPTY_FRAME_HEIGHT_CELLS,
    ...group,
  };
}

// --- Rectangles --------------------------------------------------------------

export function rightOf(rect: LayoutRect): number {
  return rect.col + rect.width;
}

export function bottomOf(rect: LayoutRect): number {
  return rect.row + rect.height;
}

export function movedRect(
  rect: LayoutRect,
  cols: number,
  rows: number,
): LayoutRect {
  return { ...rect, col: rect.col + cols, row: rect.row + rows };
}

/** Clear cells between two boxes; negative while they overlap. */
export function separation(a: LayoutRect, b: LayoutRect): number {
  const across = Math.max(b.col - rightOf(a), a.col - rightOf(b));
  const down = Math.max(b.row - bottomOf(a), a.row - bottomOf(b));
  return Math.max(across, down);
}

export function rectsOverlap(a: LayoutRect, b: LayoutRect): boolean {
  return separation(a, b) < 0;
}

export function boundingRect(rects: readonly LayoutRect[]): LayoutRect {
  if (rects.length === 0) throw new Error("A bounding box needs a box");
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const rect of rects) {
    left = Math.min(left, rect.col);
    top = Math.min(top, rect.row);
    right = Math.max(right, rightOf(rect));
    bottom = Math.max(bottom, bottomOf(rect));
  }
  return { col: left, row: top, width: right - left, height: bottom - top };
}

export function rectAt(item: LayoutItem, point: LayoutPoint): LayoutRect {
  return {
    col: point.col,
    row: point.row,
    width: item.widthCells,
    height: item.heightCells,
  };
}

export function origCorner(item: LayoutItem): LayoutPoint {
  return { col: item.origCol, row: item.origRow };
}

export function origRect(item: LayoutItem): LayoutRect {
  return rectAt(item, origCorner(item));
}

/** Where an empty frame stands, when it has a place already. */
export function storedRect(group: LayoutGroup): LayoutRect | null {
  if (group.emptyCol === null || group.emptyRow === null) return null;
  return {
    col: group.emptyCol,
    row: group.emptyRow,
    width: group.minWidthCells,
    height: group.minHeightCells,
  };
}

export function frameAround(
  members: LayoutRect,
  {
    framePaddingCells: padding,
    frameHeaderCells: header,
  }: Pick<LayoutParams, "framePaddingCells" | "frameHeaderCells">,
): LayoutRect {
  return {
    col: members.col - padding,
    row: members.row - padding - header,
    width: members.width + 2 * padding,
    height: members.height + 2 * padding + header,
  };
}

/** The point, or the map entry, that the algorithm has put there itself. */
export function cellOf<Value>(
  cells: ReadonlyMap<string, Value>,
  id: string,
): Value {
  const cell = cells.get(id);
  if (cell === undefined) throw new Error(`Layout has no cell for '${id}'`);
  return cell;
}

/** Refuse a canvas whose ids are ambiguous or name a frame that is not there. */
export function checkCanvas(
  items: readonly LayoutItem[],
  groups: readonly LayoutGroup[],
): void {
  const itemIds = new Set(items.map((item) => item.id));
  const groupIds = new Set(groups.map((group) => group.id));
  if (itemIds.size !== items.length || groupIds.size !== groups.length)
    throw new Error("Layout items and groups need unique ids");
  for (const item of items) {
    if (item.groupId !== null && !groupIds.has(item.groupId))
      throw new Error(
        `Layout item '${item.id}' is in unknown group '${item.groupId}'`,
      );
  }
}
