import { describe, expect, it } from "vitest";

import type { AuthoredGraphDocument } from "../../authoring/graph-document";
import { addNodeCommand } from "../../authoring/graph-document-adapter";
import { createWorkflowNodeData } from "../../authoring/types";
import type {
  CellCardSurfaceData,
  GraphFrameSurfaceData,
} from "../../cell-canvas/cell-contracts";
import { CELL_SIZE } from "../../cell-canvas/cell-model";
import { frameCardId } from "../../cell-canvas/graph-frame-cards";
import { nodeSpecFixture } from "../../test-fixtures";
import {
  graphIdAtPoint,
  graphIdForSteps,
  graphIdOfCard,
  obstaclesInGraph,
  type PlacedCard,
} from "./graph-placement";

function frame(graphId: string, memberIds: readonly string[]) {
  const surface: GraphFrameSurfaceData = {
    kind: "graph",
    graphId,
    name: graphId,
    color: "#475569",
    memberIds,
    callerCount: 0,
    callability: [],
    ports: [],
  };
  return { [frameCardId(graphId)]: surface satisfies CellCardSurfaceData };
}

function card(id: string, col: number, widthCells = 20): PlacedCard {
  return { id, col, row: 0, widthCells, heightCells: 12 };
}

const cell = (col: number, row: number) => ({
  x: col * CELL_SIZE,
  y: row * CELL_SIZE,
});

const EMPTY: AuthoredGraphDocument = {
  name: "Project",
  graphs: [],
  nodes: [],
  edges: [],
  origins: [],
  cards: [],
  bindings: [],
  notes: [],
  views: [],
};

describe("graphIdAtPoint", () => {
  const surfaces = {
    ...frame("read", ["ocr"]),
    ...frame("check", []),
  };
  const shown = [
    card(frameCardId("read"), 0),
    card("ocr", 2, 8),
    card(frameCardId("check"), 15),
  ];

  it("answers the frame under the point and null beside every frame", () => {
    expect(graphIdAtPoint(cell(3, 3), shown, surfaces)).toBe("read");
    expect(graphIdAtPoint(cell(3, 12), shown, surfaces)).toBeNull();
  });

  it("answers the topmost of two frames that overlap", () => {
    expect(graphIdAtPoint(cell(16, 3), shown, surfaces)).toBe("check");
  });

  it("takes an empty frame, but not one whose members are folded away", () => {
    const folded = shown.filter(({ id }) => id !== "ocr");

    expect(graphIdAtPoint(cell(3, 3), folded, surfaces)).toBeNull();
    expect(graphIdAtPoint(cell(30, 3), folded, surfaces)).toBe("check");
  });
});

describe("graphIdOfCard", () => {
  it("reads the Graph of a step, and of the frame itself", () => {
    const step = addNodeCommand(
      "ocr",
      createWorkflowNodeData(nodeSpecFixture({ operator_id: "ocr.read" })),
      { x: 0, y: 0 },
      "read",
    ).node;
    const document = { ...EMPTY, nodes: [step] };

    expect(graphIdOfCard(document, "ocr")).toBe("read");
    expect(graphIdOfCard(document, frameCardId("read"))).toBe("read");
    expect(graphIdOfCard(document, "gone")).toBeNull();
  });
});

describe("obstaclesInGraph", () => {
  it("leaves out only the frame of the Graph that is joined", () => {
    const cards = [
      card(frameCardId("read"), 0),
      card("ocr", 2),
      card(frameCardId("check"), 40),
    ];

    const obstacles = obstaclesInGraph(cards, "read").map(({ id }) => id);

    expect(obstacles).toEqual(["ocr", frameCardId("check")]);
    expect(obstaclesInGraph(cards, null)).toBe(cards);
  });
});

describe("graphIdForSteps", () => {
  it("places a call outside the Graph it would call in a circle", () => {
    const call = nodeSpecFixture({
      operator_id: "read",
      plugin_slug: "project-graphs",
    });

    expect(graphIdForSteps(EMPTY, "read", [call])).toBeNull();
    expect(graphIdForSteps(EMPTY, "check", [call])).toBe("check");
  });
});
