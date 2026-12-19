import type { CellCardSurfaceData } from "./cell-contracts";
import type { CellCardModel, CellRect } from "./cell-model";
import { isSectionCard, sectionMinimumSize } from "./section-containment";

/** Leave room for the name and the ports on either side of the cards. */
export const FRAME_PADDING_CELLS = 2;

/** Project the frame from rendered cards, including any live preview sizes. */
export function frameAroundMembers(
  frame: CellCardModel,
  memberIds: readonly string[],
  rectOf: (id: string) => CellRect | undefined,
): CellCardModel {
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
  if (left === Infinity) return frame;
  const col = left - FRAME_PADDING_CELLS;
  const row = top - FRAME_PADDING_CELLS;
  const widthCells = right - left + 2 * FRAME_PADDING_CELLS;
  const heightCells = bottom - top + 2 * FRAME_PADDING_CELLS;
  if (
    frame.resizable === false &&
    frame.col === col &&
    frame.row === row &&
    frame.widthCells === widthCells &&
    frame.heightCells === heightCells
  )
    return frame;
  return {
    ...frame,
    col,
    row,
    widthCells,
    heightCells,
    resizable: false,
    resizeBounds: undefined,
  };
}

/** Keep authored geometry for empty graphs and for legacy section migration. */
export function withSectionFrames(
  cards: readonly CellCardModel[],
  surfaces: Readonly<Record<string, CellCardSurfaceData>>,
): CellCardModel[] {
  let byId: Map<string, CellCardModel> | undefined;
  const memberRect = (id: string) => {
    if (isSectionCard(id, surfaces)) return undefined;
    byId ??= new Map(cards.map((card) => [card.id, card]));
    return byId.get(id);
  };
  return cards.map((card) => {
    const surface = surfaces[card.id];
    if (surface?.kind !== "annotation" || surface.variant !== "section")
      return card;
    if (surface.memberIds !== undefined) {
      return frameAroundMembers(card, surface.memberIds, memberRect);
    }
    if (!card.resizeBounds) return card;
    const floor = sectionMinimumSize(card, cards, surfaces);
    if (!floor) return card;
    const bounds = card.resizeBounds;
    return {
      ...card,
      resizeBounds: {
        ...bounds,
        minWidthCells: Math.max(bounds.minWidthCells, floor.widthCells),
        minHeightCells: Math.max(bounds.minHeightCells, floor.heightCells),
      },
    };
  });
}
