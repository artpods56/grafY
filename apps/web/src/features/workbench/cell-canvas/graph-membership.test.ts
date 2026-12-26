import { describe, expect, it } from "vitest";

import type { CellCardSurfaceData } from "./cell-contracts";
import type { CellCardModel } from "./cell-model";
import { withGraphFrames } from "./graph-frame-cards";
import {
  membersAfterChange,
  membershipAfterDrop,
  withGraphMembers,
  type MembershipDrop,
} from "./graph-membership";

function frame(
  graphId: string,
  memberIds: readonly string[] = [],
): CellCardSurfaceData {
  return {
    kind: "graph",
    graphId,
    name: graphId,
    color: "slate",
    memberIds,
    callerCount: 0,
    callability: [],
    ports: [],
  };
}

const STEP: CellCardSurfaceData = { kind: "operator" };
const NOTE: CellCardSurfaceData = {
  kind: "annotation",
  color: "slate",
  bodyText: "",
};

describe("what moves with a frame", () => {
  const surfaces = {
    "graph:g": frame("g", ["node", "note", "missing"]),
    "graph:empty": frame("empty"),
    note: NOTE,
    node: STEP,
    other: STEP,
  };
  const cards = Object.keys(surfaces).map((id) => ({ id }));
  const moving = (...ids: string[]) =>
    [...withGraphMembers(new Set(ids), cards, surfaces)].sort();

  it("takes along the steps and notes of a Graph that are on this canvas", () => {
    expect(moving("graph:g")).toEqual(["graph:g", "node", "note"]);
  });

  it("keeps the rest of the selection beside the members", () => {
    expect(moving("graph:g", "other")).toEqual([
      "graph:g",
      "node",
      "note",
      "other",
    ]);
  });

  it("moves an empty frame, or a single member, by itself", () => {
    expect(moving("graph:empty")).toEqual(["graph:empty"]);
    expect(moving("node")).toEqual(["node"]);
  });
});

describe("what a drop does to membership", () => {
  const box = (id: string, col: number, row = 0): CellCardModel => ({
    id,
    title: id,
    subtitle: "",
    col,
    row,
    widthCells: 10,
    heightCells: 6,
    ports: [],
  });
  const surfaces = {
    "graph:left": frame("left", ["a", "b"]),
    "graph:right": frame("right", ["c"]),
    "graph:empty": frame("empty"),
    a: STEP,
    b: STEP,
    c: STEP,
    loose: STEP,
  };
  // left: cols -2..26, right: cols 58..72, empty: cols 0..16 from row 40.
  const cards = withGraphFrames(
    [
      box("graph:left", 0),
      box("graph:right", 0),
      { ...box("graph:empty", 0, 40), widthCells: 16, heightCells: 8 },
      box("a", 0),
      box("b", 14),
      box("c", 60),
      box("loose", 40),
    ],
    surfaces,
  );
  const drop = (
    anchorId: string,
    cols: number,
    rows = 0,
    options: Partial<MembershipDrop> = {},
  ) =>
    membershipAfterDrop({
      cards,
      surfaces,
      movingIds: new Set([anchorId]),
      anchorId,
      delta: { col: cols, row: rows },
      ...options,
    });

  it("takes a loose step dropped on a frame into its Graph", () => {
    expect(drop("loose", 18)).toEqual({ cardIds: ["loose"], graphId: "right" });
  });

  it("takes a step dropped on an empty frame into its Graph", () => {
    expect(drop("loose", -38, 40)).toEqual({
      cardIds: ["loose"],
      graphId: "empty",
    });
  });

  it("moves a member straight from one Graph into another", () => {
    expect(drop("b", 46)).toEqual({ cardIds: ["b"], graphId: "right" });
  });

  it("lets a member out once it is past the frame", () => {
    expect(drop("b", 0, 20)).toEqual({ cardIds: ["b"], graphId: null });
  });

  it("keeps a member that is moved about inside its frame", () => {
    expect(drop("b", 3, 2)).toBeNull();
    expect(drop("b", -4, 2)).toBeNull();
  });

  it("never drops the last member out, since the frame goes along", () => {
    expect(drop("c", 40, 40)).toBeNull();
  });

  it("nests no Graph in another when a frame is dropped on one", () => {
    expect(
      drop("graph:right", -56, 0, {
        movingIds: new Set(["graph:right", "c"]),
      }),
    ).toBeNull();
  });

  it("takes everything held along with the card under the pointer", () => {
    expect(
      drop("loose", 18, 0, { movingIds: new Set(["loose", "a"]) }),
    ).toEqual({ cardIds: ["loose", "a"], graphId: "right" });
  });

  it("does not drop into a folded Graph, whose members are out of sight", () => {
    const folded = cards.filter(({ id }) => id !== "c");

    expect(drop("loose", 18, 0, { cards: folded })).toBeNull();
  });

  it("offers nothing the document would refuse", () => {
    expect(drop("loose", 18, 0, { canAssign: () => false })).toBeNull();
  });

  it("draws each frame around who would be in it", () => {
    const change = { cardIds: ["b"], graphId: "right" };

    expect(membersAfterChange(["a", "b"], "graph:left", change)).toEqual(["a"]);
    expect(membersAfterChange(["c"], "graph:right", change)).toEqual([
      "c",
      "b",
    ]);
    expect(membersAfterChange(["c"], "graph:right", null)).toEqual(["c"]);
  });
});
