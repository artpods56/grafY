import { describe, expect, it } from "vitest";

import type { CellCardSurfaceData } from "./cell-contracts";
import type { CellCardModel } from "./cell-model";
import { planSectionFit } from "./section-fit";

function card(
  id: string,
  col: number,
  row: number,
  widthCells: number,
  heightCells: number,
): CellCardModel {
  return {
    id,
    title: id,
    subtitle: "",
    col,
    row,
    widthCells,
    heightCells,
    ports: [],
  };
}

const surfaces: Record<string, CellCardSurfaceData> = {
  section: {
    kind: "annotation",
    variant: "section",
    color: "slate",
    title: "Ingest",
    bodyText: "",
    layer: "under-cards",
  },
  node: { kind: "operator" } as unknown as CellCardSurfaceData,
};

const cards = [card("section", 10, 10, 20, 12), card("node", 12, 12, 6, 4)];

describe("planSectionFit", () => {
  it("asks for nothing when a card is dropped wholly inside", () => {
    const fit = planSectionFit(cards, surfaces, {
      moves: [{ cardId: "node", col: 14, row: 14 }],
    });
    expect(fit).toEqual({ moves: [], resizes: [] });
  });

  it("grows a section to the right and down around a card dropped over its edge", () => {
    // Centre at col 28 is inside; the body ends at col 31, past the edge at 30.
    const fit = planSectionFit(cards, surfaces, {
      moves: [{ cardId: "node", col: 25, row: 17 }],
    });
    expect(fit.moves).toEqual([]);
    expect(fit.resizes).toEqual([
      { cardId: "section", widthCells: 22, heightCells: 12 },
    ]);
  });

  it("moves a section's corner when it grows leftward", () => {
    const fit = planSectionFit(cards, surfaces, {
      // Centre at col 11 is inside; the body starts at col 8, left of the edge at 10.
      moves: [{ cardId: "node", col: 8, row: 12 }],
    });
    expect(fit.moves).toEqual([{ cardId: "section", col: 7, row: 10 }]);
    expect(fit.resizes).toEqual([
      { cardId: "section", widthCells: 23, heightCells: 12 },
    ]);
  });

  it("grows a section that is resized over a card's centre", () => {
    const wide = [...cards, card("other", 28, 12, 6, 4)];
    // At 22 wide the section ends at col 32: the card at 28..34 has its centre
    // (31) inside and hangs over, so the section grows to take it in.
    expect(
      planSectionFit(wide, surfaces, {
        resize: { cardId: "section", widthCells: 22, heightCells: 12 },
      }).resizes,
    ).toEqual([{ cardId: "section", widthCells: 25, heightCells: 12 }]);
  });

  it("pushes a neighbour clear when a resize cuts it from outside", () => {
    const wide = [...cards, card("other", 28, 12, 6, 4)];
    // At 19 wide the section ends at col 29, across the card at 28..34 whose
    // centre (31) is outside: the card moves out, the section stays.
    expect(
      planSectionFit(wide, surfaces, {
        resize: { cardId: "section", widthCells: 19, heightCells: 12 },
      }),
    ).toEqual({ moves: [{ cardId: "other", col: 29, row: 12 }], resizes: [] });
  });

  it("pushes a flush neighbour clear when a drop makes the section grow into it", () => {
    // The dropped card hangs one cell over the edge at col 30 and the section
    // grows to col 32; the neighbour flush at col 30 would now be cut.
    const crowded = [
      card("section", 10, 10, 20, 12),
      card("node", 25, 12, 6, 4),
      card("other", 30, 20, 8, 4),
    ];
    const fit = planSectionFit(crowded, surfaces, {
      moves: [{ cardId: "node", col: 25, row: 12 }],
    });
    expect(fit.resizes).toEqual([
      { cardId: "section", widthCells: 22, heightCells: 12 },
    ]);
    expect(fit.moves).toEqual([{ cardId: "other", col: 32, row: 20 }]);
  });
});
