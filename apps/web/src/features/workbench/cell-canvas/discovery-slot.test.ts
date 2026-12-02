import { describe, expect, it } from "vitest";
import { PUNCHED_PORT_INSET } from "./cell-model";
import {
  skeletonFitsOnCanvas,
  skeletonRectForDrop,
  skeletonSocket,
} from "./discovery-slot";

describe("wire drop footprint", () => {
  it.each(["downstream", "upstream"] as const)(
    "snaps the first %s socket to the nearest grid placement",
    (direction) => {
      for (const punched of [false, true]) {
        const rect = { col: -3, row: -4, widthCells: 12, heightCells: 6 };
        const inset = punched ? PUNCHED_PORT_INSET : 0;
        const socket = {
          x: direction === "downstream" ? -75 + inset : 225 - inset,
          y: -62.5,
        };
        expect(skeletonSocket(rect, direction, punched)).toEqual(socket);
        expect(
          skeletonRectForDrop(
            { x: socket.x + 11, y: socket.y - 12 },
            direction,
            punched,
          ),
        ).toEqual(rect);
      }
    },
  );
  it("allows touching edges and rejects an overlap of one cell", () => {
    const rect = { col: 3, row: 4, widthCells: 12, heightCells: 6 };
    expect(skeletonFitsOnCanvas(rect, [])).toBe(true);
    expect(
      skeletonFitsOnCanvas(rect, [
        { ...rect, col: 15 },
        { ...rect, row: 10 },
      ]),
    ).toBe(true);
    expect(skeletonFitsOnCanvas(rect, [{ ...rect, col: 14, row: 9 }])).toBe(
      false,
    );
    expect(skeletonFitsOnCanvas(rect, [rect])).toBe(false);
  });
});
