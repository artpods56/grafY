import { describe, expect, it } from "vitest";

import { FRAME_HEADER, FRAME_PADDING } from "../authoring/graph-frames";
import type { CellCardSurfaceData } from "./cell-contracts";
import {
  frameCardId,
  frameRect,
  graphIdOfFrameCard,
  withGraphFrames,
} from "./graph-frame-cards";
import { CELL_SIZE, type CellCardModel } from "./cell-model";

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

function frameOf(memberIds: readonly string[]): CellCardSurfaceData {
  return {
    kind: "graph",
    graphId: "g",
    name: "Read a scan",
    color: "slate",
    memberIds,
    callerCount: 0,
    callability: [],
    ports: [],
  };
}

describe("Graph frames", () => {
  it("follows a member anywhere and ignores cards that only stand inside", () => {
    const frame = card("graph:g", 0, 0, 16, 8);
    const bystander = card("other", 3, 3, 10, 10);
    const surfaces = { "graph:g": frameOf(["node"]) };

    const [before] = withGraphFrames(
      [frame, card("node", -16, -6, 10, 6), bystander],
      surfaces,
    );
    const [after] = withGraphFrames(
      [frame, card("node", 45, 70, 18, 12), bystander],
      surfaces,
    );

    expect(before).toMatchObject({
      col: -18,
      row: -9,
      widthCells: 14,
      heightCells: 11,
    });
    expect(after).toMatchObject({
      col: 43,
      row: 67,
      widthCells: 22,
      heightCells: 17,
    });
    expect(frame).toMatchObject({ col: 0, row: 0 });
  });

  it("leaves the padding and the header Core does", () => {
    const rect = frameRect(["node"], () => card("node", 4, 8, 12, 6));

    expect(rect).toMatchObject({
      col: 4 - FRAME_PADDING / CELL_SIZE,
      row: 8 - (FRAME_PADDING + FRAME_HEADER) / CELL_SIZE,
    });
  });

  it("keeps an empty frame where it is, whatever stands on it", () => {
    const frame = card("graph:g", 0, 0, 16, 8);

    const [drawn] = withGraphFrames([frame, card("node", 2, 2, 15, 7)], {
      "graph:g": frameOf([]),
    });

    expect(drawn).toBe(frame);
  });

  it("tells a Graph from a step with the same id", () => {
    expect(graphIdOfFrameCard(frameCardId("ocr"))).toBe("ocr");
    expect(graphIdOfFrameCard("ocr")).toBeNull();
  });
});
