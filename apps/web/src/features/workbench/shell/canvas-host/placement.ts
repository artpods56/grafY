import type { XYPosition } from "../../authoring/types";
import type { ScreenBox } from "../../cell-canvas/cell-fit-clearance";
import {
  cellToWorldOrigin,
  worldToCell,
  type CellRect,
} from "../../cell-canvas/cell-model";
import { nearestFreeRect } from "../../cell-canvas/discovery-slot";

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
  readonly cards: readonly (CellRect & { readonly id: string })[];
  /** The one selected card, when exactly one is selected. */
  readonly selectedCardId: string | null;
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
  footprint = NEW_STEP_FOOTPRINT_CELLS,
}: StepPlacementInput): XYPosition {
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
  const slot = nearestFreeRect(start, cards);
  return cellToWorldOrigin(slot.col, slot.row);
}
