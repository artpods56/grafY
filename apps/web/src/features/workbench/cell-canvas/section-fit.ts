import type { CellCardSurfaceData, CellResizeCommit } from "./cell-contracts";
import type { CellCardModel } from "./cell-model";
import {
  clearOfSectionEdges,
  growSectionsToFit,
  isAnnotationCard,
  isLegacySection,
} from "./section-containment";

/** Where a card now sits, as a drag commits it. */
export interface CellCardPlacement {
  readonly cardId: string;
  readonly col: number;
  readonly row: number;
}

/** What a gesture changed: cards moved, or one card resized. */
export interface CellLayoutChange {
  readonly moves?: readonly CellCardPlacement[];
  readonly resize?: CellResizeCommit;
}

/**
 * What must follow a change so each card is wholly inside or wholly outside
 * every section: sections that grow around a card with its centre inside, and
 * cards moved clear of an edge they would otherwise straddle with their centre
 * outside (a section that grew or was resized across a neighbour).
 */
export interface SectionFit {
  readonly moves: readonly CellCardPlacement[];
  readonly resizes: readonly CellResizeCommit[];
}

/** Growing can push a card into another section, so this repeats a few times. */
const MAX_SETTLE_PASSES = 4;

/**
 * Applies `change` to `cards` and returns the section moves and resizes, and
 * the neighbour moves, that keep the rule. Empty when the change leaves it
 * intact. Plain annotations are never pushed, and neither is a section: a card
 * a section's edge cuts is moved, never the other way round.
 */
export function planSectionFit(
  cards: readonly CellCardModel[],
  surfaces: Readonly<Record<string, CellCardSurfaceData>>,
  change: CellLayoutChange,
): SectionFit {
  if (!cards.some((card) => isLegacySection(card.id, surfaces))) {
    return { moves: [], resizes: [] };
  }
  const placed = new Map(change.moves?.map((move) => [move.cardId, move]));
  const after = cards.map((card) => {
    const move = placed.get(card.id);
    const resized = change.resize?.cardId === card.id ? change.resize : null;
    if (!move && !resized) return card;
    return {
      ...card,
      col: move?.col ?? card.col,
      row: move?.row ?? card.row,
      widthCells: resized?.widthCells ?? card.widthCells,
      heightCells: resized?.heightCells ?? card.heightCells,
    };
  });
  const settled = new Map(after.map((card) => [card.id, card]));
  for (let pass = 0; pass < MAX_SETTLE_PASSES; pass += 1) {
    let changed = false;
    for (const [cardId, grown] of growSectionsToFit(
      [...settled.values()],
      surfaces,
    )) {
      const card = settled.get(cardId);
      if (card) settled.set(cardId, { ...card, ...grown });
      changed = true;
    }
    const sections = [...settled.values()].filter((card) =>
      isLegacySection(card.id, surfaces),
    );
    for (const card of [...settled.values()]) {
      if (isAnnotationCard(card.id, surfaces)) continue;
      const clear = clearOfSectionEdges(card, sections);
      if (clear.col === 0 && clear.row === 0) continue;
      settled.set(card.id, {
        ...card,
        col: card.col + clear.col,
        row: card.row + clear.row,
      });
      changed = true;
    }
    if (!changed) break;
  }
  const moves: CellCardPlacement[] = [];
  const resizes: CellResizeCommit[] = [];
  for (const was of after) {
    const now = settled.get(was.id);
    if (!now) continue;
    if (now.col !== was.col || now.row !== was.row) {
      moves.push({ cardId: was.id, col: now.col, row: now.row });
    }
    if (
      now.widthCells !== was.widthCells ||
      now.heightCells !== was.heightCells
    ) {
      resizes.push({
        cardId: was.id,
        widthCells: now.widthCells,
        heightCells: now.heightCells,
      });
    }
  }
  return { moves, resizes };
}
