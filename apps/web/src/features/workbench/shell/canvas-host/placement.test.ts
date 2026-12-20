import { describe, expect, it } from "vitest";

import {
  NEW_STEP_FOOTPRINT_CELLS,
  planStepPlacement,
  planCommentPlacement,
  shiftOntoFreeCells,
  visibleCentre,
} from "./placement";

describe("planStepPlacement", () => {
  it("centres a new step on the visible centre of an empty canvas", () => {
    const at = planStepPlacement({
      centre: { x: 500, y: 300 },
      cards: [],
      selectedCardId: null,
    });
    // Cell (20, 12) minus half the 11 × 9 footprint.
    expect(at).toEqual({ x: (20 - 5) * 25, y: (12 - 4) * 25 });
  });

  it("puts a new step one cell to the right of the selected card", () => {
    const at = planStepPlacement({
      centre: { x: 5000, y: 5000 },
      cards: [{ id: "a", col: 2, row: 3, widthCells: 10, heightCells: 8 }],
      selectedCardId: "a",
    });
    expect(at).toEqual({ x: (2 + 10 + 1) * 25, y: 3 * 25 });
  });

  it("moves off a card that sits where the step would land", () => {
    const blocker = {
      id: "b",
      col: 15,
      row: 8,
      ...NEW_STEP_FOOTPRINT_CELLS,
    };
    const at = planStepPlacement({
      centre: { x: 500, y: 300 },
      cards: [blocker],
      selectedCardId: null,
    });
    const col = at.x / 25;
    const row = at.y / 25;
    const overlaps =
      col < blocker.col + blocker.widthCells &&
      col + NEW_STEP_FOOTPRINT_CELLS.widthCells > blocker.col &&
      row < blocker.row + blocker.heightCells &&
      row + NEW_STEP_FOOTPRINT_CELLS.heightCells > blocker.row;
    expect(overlaps).toBe(false);
  });
});

describe("planCommentPlacement", () => {
  const cards = [
    { id: "a", col: 2, row: 3, widthCells: 10, heightCells: 8 },
    { id: "b", col: 17, row: 5, widthCells: 9, heightCells: 8 },
  ];
  it("places beside the entire selection and avoids an occupied corner", () => {
    const corner = { x: 27 * 25, y: 3 * 25 };
    expect(planCommentPlacement(cards, ["a", "b"])).toEqual(corner);
    expect(
      planCommentPlacement(
        [
          ...cards,
          { id: "occupied", col: 27, row: 3, widthCells: 5, heightCells: 6 },
        ],
        ["a", "b"],
      ),
    ).not.toEqual(corner);
  });
  it("does not comment on a stale or empty selection", () => {
    expect(planCommentPlacement(cards, ["gone"])).toBeNull();
    expect(planCommentPlacement(cards, [])).toBeNull();
  });
});

describe("visibleCentre", () => {
  const canvas = { left: 0, top: 0, right: 400, bottom: 800 };

  it("is the middle of the canvas without chrome", () => {
    expect(visibleCentre(canvas, null)).toEqual({ x: 200, y: 400 });
  });

  it("leaves out a bar along the bottom and a header along the top", () => {
    expect(
      visibleCentre(canvas, [
        { left: 0, top: 700, right: 400, bottom: 800 },
        { left: 0, top: 0, right: 400, bottom: 100 },
      ]),
    ).toEqual({ x: 200, y: 400 });
    expect(
      visibleCentre(canvas, [{ left: 0, top: 600, right: 400, bottom: 800 }]),
    ).toEqual({ x: 200, y: 300 });
  });
});

describe("shiftOntoFreeCells", () => {
  it("reserves the cell the rendered card rounds into, including its header gap", () => {
    const existing = { col: 11, row: 0, widthCells: 3, heightCells: 8 };
    const [placed] = shiftOntoFreeCells(
      [{ x: 13, y: 25, width: 250, height: 150 }],
      [existing],
    );
    // x=13 rounds to column 1. Shift left one cell to keep column 10 clear.
    expect(placed).toEqual({ x: -12, y: 25 });
  });

  it("keeps a row that lands on empty cells where it is", () => {
    expect(
      shiftOntoFreeCells([{ x: 100, y: 100, width: 250, height: 150 }], []),
    ).toEqual([{ x: 100, y: 100 }]);
  });

  it("moves the whole row off a card, keeping its shape", () => {
    const card = { col: 0, row: 0, widthCells: 12, heightCells: 8 };
    const placed = shiftOntoFreeCells(
      [
        { x: 50, y: 50, width: 250, height: 150 },
        { x: 324, y: 50, width: 250, height: 150 },
      ],
      [card],
    );
    expect(placed).toHaveLength(2);
    expect(placed[1]!.x - placed[0]!.x).toBe(274);
    expect(placed[1]!.y).toBe(placed[0]!.y);
    const [first] = placed;
    const overlaps =
      first!.x < (card.col + card.widthCells) * 25 &&
      first!.x + 250 > card.col * 25 &&
      first!.y < (card.row + card.heightCells) * 25 &&
      first!.y + 150 > card.row * 25;
    expect(overlaps).toBe(false);
  });
});
