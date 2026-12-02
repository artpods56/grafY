import {
  DISCOVERY_FOOTPRINT,
  operatorPortCenterOffset,
} from "../authoring/node-layout";
import { cellOriginFromWorld } from "./cell-adapter-shared";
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

export function skeletonRectForDrop(
  drop: WorldPoint,
  direction: DiscoveryDirection,
  punched: boolean,
): CellRect {
  const offset = skeletonSocket(
    skeletonAtOrigin({ x: 0, y: 0 }),
    direction,
    punched,
  );
  return skeletonAtOrigin({ x: drop.x - offset.x, y: drop.y - offset.y });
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
