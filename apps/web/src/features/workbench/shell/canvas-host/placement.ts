import { resolvePresentationMetadataByKind } from "../../artifacts/presentation/metadata";
import { DEFAULT_NOTE_LAYOUT } from "../../authoring/annotations";
import type { XYPosition } from "../../authoring/types";
import {
  MAX_AUTO_ARTIFACT_HEIGHT_CELLS,
  cellOriginFromWorld,
  snapPixelsToCell,
} from "../../cell-canvas/cell-adapter-shared";
import type { ArtifactPreviewKind } from "../../cell-canvas/cell-contracts";
import type { ScreenBox } from "../../cell-canvas/cell-fit-clearance";
import {
  CELL_SIZE,
  cellToWorldOrigin,
  worldToCell,
  type CellRect,
} from "../../cell-canvas/cell-model";
import {
  FRAME_HEADER_CELLS,
  FRAME_PADDING_CELLS,
} from "../../cell-canvas/cleanup/model";
import {
  nearestFreeRect,
  skeletonFitsOnCanvas,
} from "../../cell-canvas/discovery-slot";
import { frameCardId } from "../../cell-canvas/graph-frame-cards";
import { obstaclesInGraph, type PlacedCard } from "./graph-placement";

/**
 * Where a new step lands when nothing says where: one cell to the right of the
 * one selected card, else the middle of what the canvas shows. Either way it is
 * moved to the nearest free cells, as a dropped card is. Pure.
 */

/** The room a new step is given before it has measured itself (280 × 220). */
export const NEW_STEP_FOOTPRINT_CELLS = {
  widthCells: 11,
  heightCells: 9,
} as const;

/** Cells between the selected card and a step placed beside it. */
export const NEXT_STEP_GAP_CELLS = 1;

/**
 * The middle of `canvas` once the chrome floating over it is taken off: a bar
 * along the top or bottom edge (a phone's dock, the app header) moves the
 * centre into the part a person can see.
 */
export function visibleCentre(
  canvas: ScreenBox,
  obstacles: readonly ScreenBox[] | null,
): { x: number; y: number } {
  let { top, bottom } = canvas;
  const middle = (canvas.top + canvas.bottom) / 2;
  for (const box of obstacles ?? []) {
    const overlaps =
      box.right > canvas.left &&
      box.left < canvas.right &&
      box.bottom > canvas.top &&
      box.top < canvas.bottom;
    if (!overlaps) continue;
    if (box.top >= middle) bottom = Math.min(bottom, box.top);
    else if (box.bottom <= middle) top = Math.max(top, box.bottom);
  }
  if (bottom <= top) ({ top, bottom } = canvas);
  return {
    x: (canvas.left + canvas.right) / 2,
    y: (top + bottom) / 2,
  };
}

export type StepPlacementInput = {
  /** The visible centre of the canvas, in world coordinates. */
  readonly centre: XYPosition;
  /** Every card on the canvas, in cells. */
  readonly cards: readonly PlacedCard[];
  /** The one selected card, when exactly one is selected. */
  readonly selectedCardId: string | null;
  /** The Graph the step joins. Its frame grows around the step. */
  readonly graphId?: string | null;
  readonly footprint?: {
    readonly widthCells: number;
    readonly heightCells: number;
  };
};

/** The top-left corner, in world coordinates, a new step is placed at. */
export function planStepPlacement({
  centre,
  cards,
  selectedCardId,
  graphId = null,
  footprint = NEW_STEP_FOOTPRINT_CELLS,
}: StepPlacementInput): XYPosition {
  const obstacles = obstaclesInGraph(cards, graphId);
  const ownFrame = graphId === null ? null : frameCardId(graphId);
  if (selectedCardId !== null && selectedCardId === ownFrame) {
    const frame = cards.find((card) => card.id === ownFrame);
    if (frame) return planInsideFrame(frame, obstacles, footprint);
  }
  const selected =
    selectedCardId === null
      ? undefined
      : cards.find((card) => card.id === selectedCardId);
  const start: CellRect = selected
    ? {
        col: selected.col + selected.widthCells + NEXT_STEP_GAP_CELLS,
        row: selected.row,
        ...footprint,
      }
    : (() => {
        const cell = worldToCell(centre.x, centre.y);
        return {
          col: cell.col - Math.floor(footprint.widthCells / 2),
          row: cell.row - Math.floor(footprint.heightCells / 2),
          ...footprint,
        };
      })();
  const slot = nearestFreeRect(start, obstacles);
  return cellToWorldOrigin(slot.col, slot.row);
}

/** Right of what the frame holds, or in its corner when it holds nothing. */
function planInsideFrame(
  frame: CellRect,
  obstacles: readonly CellRect[],
  footprint: Pick<CellRect, "widthCells" | "heightCells">,
): XYPosition {
  const inside: CellRect = {
    col: frame.col + FRAME_PADDING_CELLS,
    row: frame.row + FRAME_HEADER_CELLS + FRAME_PADDING_CELLS,
    widthCells: frame.widthCells - 2 * FRAME_PADDING_CELLS,
    heightCells:
      frame.heightCells - 2 * FRAME_PADDING_CELLS - FRAME_HEADER_CELLS,
  };
  const isEmpty = skeletonFitsOnCanvas(inside, obstacles);
  const col = isEmpty
    ? inside.col
    : inside.col + inside.widthCells + NEXT_STEP_GAP_CELLS;
  const slot = nearestFreeRect(
    { ...footprint, col, row: inside.row },
    obstacles,
  );
  return cellToWorldOrigin(slot.col, slot.row);
}

/** A canvas comment is an editable text annotation beside the held cards. */
export function planCommentPlacement(
  cards: StepPlacementInput["cards"],
  selectedIds: readonly string[],
  graphId: string | null = null,
): XYPosition | null {
  const selected = new Set(selectedIds);
  const held = cards.filter(({ id }) => selected.has(id));
  if (!held.length) return null;
  const { width, height } = DEFAULT_NOTE_LAYOUT;
  const slot = nearestFreeRect(
    {
      col:
        Math.max(...held.map((card) => card.col + card.widthCells)) +
        NEXT_STEP_GAP_CELLS,
      row: Math.min(...held.map((card) => card.row)),
      widthCells: Math.ceil(width / CELL_SIZE),
      heightCells: Math.ceil(height / CELL_SIZE),
    },
    obstaclesInGraph(cards, graphId),
  );
  return cellToWorldOrigin(slot.col, slot.row);
}

// Use the card renderer's sizing policy. A picture's aspect ratio may still
// be unknown at placement, so allow it to grow up to its auto-fit limit.
export function artifactFootprint(kind?: ArtifactPreviewKind | null) {
  const { cardLayout } = resolvePresentationMetadataByKind(kind ?? "file");
  return {
    widthCells: snapPixelsToCell(cardLayout.defaultWidth),
    heightCells: cardLayout.isPictureSized
      ? MAX_AUTO_ARTIFACT_HEIGHT_CELLS
      : snapPixelsToCell(cardLayout.defaultHeight),
  };
}

/** Find room for the entire footprint, including on a densely packed canvas. */
export function freeArtifactSlot(
  start: CellRect,
  cards: readonly CellRect[],
  fallbackGap = 1,
): CellRect {
  // Keep a cell clear around the new row for headers and port controls.
  const occupied = cards.map(({ col, row, widthCells, heightCells }) => ({
    col: col - 1,
    row: row - 1,
    widthCells: widthCells + 2,
    heightCells: heightCells + 2,
  }));
  const slot = nearestFreeRect(start, occupied);
  if (skeletonFitsOnCanvas(slot, occupied)) return slot;
  // The local search is bounded. A dense graph can exhaust every candidate.
  const right = cards.reduce(
    (end, card) => Math.max(end, card.col + card.widthCells),
    slot.col,
  );
  return { ...slot, col: right + fallbackGap };
}

/** A card about to land, in world coordinates. */
export type PlannedBox = XYPosition & {
  readonly width: number;
  readonly height: number;
};

/**
 * Move a row as a unit only when its rendered footprint is occupied.
 * Snap each corner like the adapter, including drops between two cells.
 */
export function shiftOntoFreeCells(
  boxes: readonly PlannedBox[],
  cards: readonly CellRect[],
): XYPosition[] {
  if (boxes.length === 0) return [];
  const cells = boxes.map((box) => ({
    ...cellOriginFromWorld(box),
    widthCells: Math.max(1, snapPixelsToCell(box.width)),
    heightCells: Math.max(1, snapPixelsToCell(box.height)),
  }));
  const col = Math.min(...cells.map((box) => box.col));
  const row = Math.min(...cells.map((box) => box.row));
  const start = {
    col,
    row,
    widthCells: Math.max(...cells.map((box) => box.col + box.widthCells)) - col,
    heightCells:
      Math.max(...cells.map((box) => box.row + box.heightCells)) - row,
  };
  const slot = freeArtifactSlot(start, cards);
  const dx = (slot.col - start.col) * CELL_SIZE;
  const dy = (slot.row - start.row) * CELL_SIZE;
  return boxes.map((box) => ({ x: box.x + dx, y: box.y + dy }));
}
