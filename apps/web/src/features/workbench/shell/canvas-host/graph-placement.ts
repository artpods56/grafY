import type { NodeSpec } from "@/lib/api";

import type { AuthoredGraphDocument } from "../../authoring/graph-document";
import {
  isProjectGraphCallSpec,
  wouldCreateCycle,
} from "../../authoring/project-graphs";
import type { XYPosition } from "../../authoring/types";
import type { CellCardSurfaceData } from "../../cell-canvas/cell-contracts";
import { worldToCell, type CellRect } from "../../cell-canvas/cell-model";
import {
  frameCardId,
  graphIdOfFrameCard,
} from "../../cell-canvas/graph-frame-cards";

/**
 * Which Graph something new belongs to (ADR 0041), pure.
 *
 * Put down at a point, it joins the Graph whose frame is under that point. Put
 * beside a card, it joins the Graph of that card.
 */

export type PlacedCard = CellRect & { readonly id: string };

/** The Graph an item of the canvas is in. A frame stands for its own Graph. */
export function graphIdOfCard(
  document: AuthoredGraphDocument,
  cardId: string,
): string | null {
  const framed = graphIdOfFrameCard(cardId);
  if (framed !== null) return framed;
  const item =
    document.nodes.find(({ id }) => id === cardId) ??
    document.cards.find(({ id }) => id === cardId) ??
    document.notes.find(({ id }) => id === cardId);
  return item?.graph_id ?? null;
}

/**
 * The Graph whose frame is topmost at `point`, or null outside every frame.
 * `shown` are the drawn cards only: a folded Graph, whose members are not drawn,
 * takes nothing in, as with a drop.
 */
export function graphIdAtPoint(
  point: XYPosition,
  shown: readonly PlacedCard[],
  surfaces: Readonly<Record<string, CellCardSurfaceData>>,
): string | null {
  const { col, row } = worldToCell(point.x, point.y);
  const shownIds = new Set(shown.map(({ id }) => id));
  let under: string | null = null;
  for (const card of shown) {
    const surface = surfaces[card.id];
    if (surface?.kind !== "graph") continue;
    const { graphId, memberIds } = surface;
    if (memberIds.length && !memberIds.some((id) => shownIds.has(id))) continue;
    const isInside =
      col >= card.col &&
      col < card.col + card.widthCells &&
      row >= card.row &&
      row < card.row + card.heightCells;
    if (isInside) under = graphId;
  }
  return under;
}

/**
 * What a new item of `graphId` has to keep clear of. The frame of its own Graph
 * is drawn around it, so only that one is no obstacle.
 */
export function obstaclesInGraph<Card extends { readonly id: string }>(
  cards: readonly Card[],
  graphId: string | null,
): readonly Card[] {
  if (graphId === null) return cards;
  const frameId = frameCardId(graphId);
  return cards.filter(({ id }) => id !== frameId);
}

/**
 * `graphId`, or null for a step that would make Graphs call each other in a
 * circle there. Such a step is still placed, outside every Graph.
 */
export function graphIdForSteps(
  document: AuthoredGraphDocument,
  graphId: string | null,
  specs: readonly NodeSpec[],
): string | null {
  const closesCircle = specs.some(
    (spec) =>
      isProjectGraphCallSpec(spec) &&
      wouldCreateCycle(document, graphId, spec.operator_id),
  );
  return closesCircle ? null : graphId;
}
