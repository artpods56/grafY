import { describe, expect, it } from "vitest";

import type { CellCardModel, CellGraph, CellPipeModel } from "./cell-model";
import { pipeChannelOptions } from "./PipeChannelMenu";

function card(
  id: string,
  title: string,
  col: number,
  row: number,
): CellCardModel {
  return {
    id,
    title,
    subtitle: "",
    col,
    row,
    widthCells: 12,
    heightCells: 4,
    ports: [
      {
        id: "text",
        name: "Notes",
        direction: "input",
        rowOffset: 1,
        artifactTypeId: "scalar.text",
        shape: "one",
      },
    ],
  };
}

function pipe(id: string, targetCardId: string): CellPipeModel {
  return {
    id,
    sourceCardId: "source",
    sourcePortId: "text",
    targetCardId,
    targetPortId: "text",
  };
}

describe("pipe channel choices", () => {
  it("orders destinations visually and disambiguates repeated titles", () => {
    const graph: CellGraph = {
      cards: [
        card("source", "Text", 0, 0),
        card("lower", "Read text", 20, 20),
        card("upper-right", "Read text", 30, 5),
        card("upper-left", "Review", 20, 5),
      ],
      pipes: [
        pipe("to-lower", "lower"),
        pipe("to-upper-right", "upper-right"),
        pipe("to-upper-left", "upper-left"),
      ],
    };

    expect(
      pipeChannelOptions(
        ["to-lower", "to-upper-right", "to-upper-left"],
        graph,
      ),
    ).toEqual([
      { id: "to-upper-left", title: "Review", port: "Notes" },
      { id: "to-upper-right", title: "Read text 1", port: "Notes" },
      { id: "to-lower", title: "Read text 2", port: "Notes" },
    ]);
  });

  it("omits missing pipes, targets and ports without exposing ids", () => {
    const graph: CellGraph = {
      cards: [card("source", "Text", 0, 0), card("target", "OCR", 20, 5)],
      pipes: [
        pipe("valid", "target"),
        pipe("missing-target", "gone"),
        { ...pipe("missing-port", "target"), targetPortId: "gone" },
      ],
    };

    expect(
      pipeChannelOptions(
        ["valid", "missing-target", "missing-port", "missing-pipe"],
        graph,
      ),
    ).toEqual([{ id: "valid", title: "OCR", port: "Notes" }]);
  });
});
