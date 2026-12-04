import { describe, expect, it } from "vitest";

import {
  NEW_STEP_FOOTPRINT_CELLS,
  planStepPlacement,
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
