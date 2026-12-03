import {
  DISCOVERY_FOOTPRINT,
  operatorPortCenterOffset,
} from "../authoring/node-layout";
import { cellOriginFromWorld } from "./cell-adapter-shared";
import { nearestPlaceableCell } from "./cell-group-drag";
import {
  CELL_SIZE,
  PUNCHED_PORT_INSET,
  type CellRect,
  type WorldPoint,
} from "./cell-model";

export type DiscoveryDirection = "downstream" | "upstream";

export function skeletonAtOrigin(origin: WorldPoint): CellRect {
  return {
    ...cellOriginFromWorld(origin),
    widthCells: DISCOVERY_FOOTPRINT.width / CELL_SIZE,
    heightCells: DISCOVERY_FOOTPRINT.height / CELL_SIZE,
  };
}

export function skeletonSocket(
  rect: CellRect,
  direction: DiscoveryDirection,
  punched: boolean,
): WorldPoint {
  const inset = punched ? PUNCHED_PORT_INSET : 0;
  return {
    x:
      direction === "downstream"
        ? rect.col * CELL_SIZE + inset
        : (rect.col + rect.widthCells) * CELL_SIZE - inset,
    y: rect.row * CELL_SIZE + operatorPortCenterOffset(0),
  };
}

/** Where the footprint's top-left sits, off the grid, for its socket to meet `drop`. */
export function skeletonOriginForDrop(
  drop: WorldPoint,
  direction: DiscoveryDirection,
  punched: boolean,
): WorldPoint {
  const offset = skeletonSocket(
    skeletonAtOrigin({ x: 0, y: 0 }),
    direction,
    punched,
  );
  return { x: drop.x - offset.x, y: drop.y - offset.y };
}

export function skeletonRectForDrop(
  drop: WorldPoint,
  direction: DiscoveryDirection,
  punched: boolean,
): CellRect {
  return skeletonAtOrigin(skeletonOriginForDrop(drop, direction, punched));
}

/**
 * `rect` moved to the nearest cell where it overlaps no card, as a dropped
 * card is; unmoved when nothing near is free.
 */
export function nearestFreeRect(
  rect: CellRect,
  cards: readonly CellRect[],
): CellRect {
  const cell = nearestPlaceableCell(rect, (col, row) =>
    skeletonFitsOnCanvas({ ...rect, col, row }, cards),
  );
  return cell ? { ...rect, col: cell.col, row: cell.row } : rect;
}

export function skeletonFitsOnCanvas(
  rect: CellRect,
  cards: readonly CellRect[],
): boolean {
  return !cards.some(
    (card) =>
      rect.col < card.col + card.widthCells &&
      card.col < rect.col + rect.widthCells &&
      rect.row < card.row + card.heightCells &&
      card.row < rect.row + rect.heightCells,
  );
}
