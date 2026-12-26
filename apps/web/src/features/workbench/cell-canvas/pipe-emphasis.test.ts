import { describe, expect, it } from "vitest";

import type { CellCardSurfaceData } from "./cell-contracts";
import type { CellPipeModel } from "./cell-model";
import { pipeEmphasis } from "./pipe-emphasis";

function wire(
  id: string,
  sourceCardId: string,
  targetCardId: string,
): CellPipeModel {
  return {
    id,
    sourceCardId,
    sourcePortId: "output",
    targetCardId,
    targetPortId: "input",
  };
}

const pipes = [
  wire("a-b", "a", "b"),
  wire("b-c", "b", "c"),
  wire("c-d", "c", "d"),
  wire("d-e", "d", "e"),
];
const noCards = new Set<string>();
const noPipes = new Set<string>();

describe("pipeEmphasis", () => {
  it("limits hover emphasis to the hovered pipe", () => {
    expect(pipeEmphasis(pipes, {}, noCards, noPipes, "b-c", null)).toEqual({
      muted: new Set(),
      active: new Set(["b-c"]),
      highlighted: new Set(["b-c"]),
    });
  });

  it("marks selected pipes active and highlights a selected card's incident pipes", () => {
    expect(
      pipeEmphasis(pipes, {}, new Set(["b"]), new Set(["c-d"]), null, null),
    ).toEqual({
      muted: new Set(),
      active: new Set(["c-d"]),
      highlighted: new Set(["a-b", "b-c", "c-d"]),
    });
  });

  it("traces incident wires through a selected named frame's members", () => {
    const frame = {
      kind: "graph",
      graphId: "frame",
      name: "Named frame",
      color: "slate",
      memberIds: ["b", "c"],
      callerCount: 0,
      callability: [],
      ports: [],
    } satisfies CellCardSurfaceData;

    expect(
      pipeEmphasis(pipes, { frame }, new Set(["frame"]), noPipes, null, null),
    ).toEqual({
      muted: new Set(),
      active: new Set(),
      highlighted: new Set(["a-b", "b-c", "c-d"]),
    });
  });

  it("keeps muted pipes out of hover, selection, and inspection state", () => {
    expect(
      pipeEmphasis(
        pipes,
        {},
        new Set(["a"]),
        new Set(["a-b", "b-c", "d-e"]),
        "a-b",
        "b-c",
        new Set(["b"]),
      ),
    ).toEqual({
      muted: new Set(["a-b", "b-c"]),
      active: new Set(["d-e"]),
      highlighted: new Set(["d-e"]),
    });
  });
});
