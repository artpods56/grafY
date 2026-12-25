import {
  EMPTY_FRAME_HEIGHT_CELLS,
  EMPTY_FRAME_WIDTH_CELLS,
  FRAME_HEADER_CELLS,
  FRAME_PADDING_CELLS,
} from "./cleanup/model";
import type { CellCardSurfaceData } from "./cell-contracts";
import type { CellCardModel, CellRect } from "./cell-model";

/**
 * A Graph's frame as a card of the scene.
 *
 * Ids are unique per kind only: a Graph and a step may both be called `ocr`. A
 * scene holds all kinds in one id space, so a frame's card has a prefix there.
 */

const FRAME_CARD_PREFIX = "graph:";

export function frameCardId(graphId: string): string {
  return `${FRAME_CARD_PREFIX}${graphId}`;
}

/** The Graph a frame card stands for, or null for the id of any other card. */
export function graphIdOfFrameCard(cardId: string): string | null {
  return cardId.startsWith(FRAME_CARD_PREFIX)
    ? cardId.slice(FRAME_CARD_PREFIX.length)
    : null;
}

export const EMPTY_FRAME_SIZE = {
  widthCells: EMPTY_FRAME_WIDTH_CELLS,
  heightCells: EMPTY_FRAME_HEIGHT_CELLS,
};

/** The frame around the drawn cards, live preview sizes included, or null. */
export function frameRect(
  memberIds: readonly string[],
  rectOf: (id: string) => CellRect | undefined,
): CellRect | null {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const id of memberIds) {
    const card = rectOf(id);
    if (!card) continue;
    left = Math.min(left, card.col);
    top = Math.min(top, card.row);
    right = Math.max(right, card.col + card.widthCells);
    bottom = Math.max(bottom, card.row + card.heightCells);
  }
  if (left === Infinity) return null;
  return {
    col: left - FRAME_PADDING_CELLS,
    row: top - FRAME_PADDING_CELLS - FRAME_HEADER_CELLS,
    widthCells: right - left + 2 * FRAME_PADDING_CELLS,
    heightCells: bottom - top + 2 * FRAME_PADDING_CELLS + FRAME_HEADER_CELLS,
  };
}

/** `frame` drawn around its members. An empty Graph's frame stays where it is. */
export function frameAroundMembers(
  frame: CellCardModel,
  memberIds: readonly string[],
  rectOf: (id: string) => CellRect | undefined,
): CellCardModel {
  const rect = frameRect(memberIds, rectOf);
  if (
    !rect ||
    (frame.col === rect.col &&
      frame.row === rect.row &&
      frame.widthCells === rect.widthCells &&
      frame.heightCells === rect.heightCells)
  )
    return frame;
  return { ...frame, ...rect };
}

/** Draw each frame around the cards of its Graph. */
export function withGraphFrames(
  cards: readonly CellCardModel[],
  surfaces: Readonly<Record<string, CellCardSurfaceData>>,
): CellCardModel[] {
  const byId = new Map(cards.map((card) => [card.id, card]));
  return cards.map((card) => {
    const surface = surfaces[card.id];
    if (surface?.kind !== "graph") return card;
    return frameAroundMembers(card, surface.memberIds, (id) => byId.get(id));
  });
}
