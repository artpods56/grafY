import type { CellCardSurfaceData } from "./cell-contracts";
import type { CellCardModel } from "./cell-model";
import { isSectionCard, sectionMinimumSize } from "./section-containment";

/**
 * A section cannot be shrunk past a card it holds: its resize floor is the
 * extent of its members, with a cell of air. Every other card is returned as it
 * is.
 */
export function withSectionResizeFloors(
  cards: readonly CellCardModel[],
  surfaces: Readonly<Record<string, CellCardSurfaceData>>,
): CellCardModel[] {
  return cards.map((card) => {
    if (!isSectionCard(card.id, surfaces) || !card.resizeBounds) return card;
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
