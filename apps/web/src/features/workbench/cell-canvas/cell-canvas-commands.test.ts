import { describe, expect, it } from "vitest";

import {
  applyGraphCommandNormalized,
  emptyCanvasDocument,
  type AuthoredGraphDocument,
  type AuthoredGraphNode,
} from "../authoring/graph-document";
import {
  canAssignToGraph,
  graphCommandsFromCellDeleteForDocument,
  graphCommandsFromCellMovesForDocument,
  graphCommandsFromOriginRole,
} from "./cell-canvas-commands";
import { originRoleInGraph } from "./cell-pipe-adapter";

function step(
  id: string,
  graphId: string | null,
  calls?: string,
): AuthoredGraphNode {
  return {
    id,
    kind: calls ? "call" : "builtin",
    operator_id: calls ?? "test.step",
    operator_version: 1,
    graph_id: graphId,
    position: { x: 0, y: 0 },
    layout: null,
    config: {},
    input_plugs: [],
    artifact_type_bindings: [],
    refresh_generation: 0,
  };
}

const VALUE = {
  artifact_id: "a1",
  artifact_type: "scalar.text",
  schema_version: 1,
};

/** `ocr` is a Graph and a step inside it. `report` calls it, and `idle` is empty. */
const canvas: AuthoredGraphDocument = {
  ...emptyCanvasDocument(),
  name: "Scans",
  graphs: ["ocr", "report", "idle"].map((id) => ({
    id,
    name: id,
    color: "#475569",
    empty_position: { x: 0, y: 0 },
  })),
  nodes: [
    step("ocr", "ocr"),
    step("call", "report", "ocr"),
    step("loose", null),
    step("loose-call", null, "report"),
  ],
  origins: [
    {
      id: "held",
      to_node: "ocr",
      to_port: "text",
      value: VALUE,
      role: "example",
      collection_mode: "map",
      conversion_path: [],
    },
    {
      id: "beside",
      to_node: "loose",
      to_port: "text",
      value: VALUE,
      role: "constant",
      collection_mode: "direct",
      conversion_path: [],
    },
  ],
  cards: [{ id: "card-1", graph_id: "ocr", position: { x: 0, y: 0 } }],
  notes: [
    {
      id: "annotation-1",
      graph_id: "ocr",
      position: { x: 0, y: 0 },
      layout: { width: 250, height: 125 },
      text: "",
      color: "#475569",
    },
  ],
};

const at = (cardId: string, col: number) => ({ cardId, col, row: 1 });

describe("commands of a drop", () => {
  it("moves a frame as its steps, cards and notes in one batch", () => {
    const commands = graphCommandsFromCellMovesForDocument(canvas, [
      at("graph:ocr", 1),
      at("ocr", 3),
      at("card-1", 4),
      at("annotation-1", 5),
    ]);

    expect(commands).toEqual([
      { kind: "move_nodes", positions: [{ node_id: "ocr", x: 75, y: 25 }] },
      { kind: "move_cards", positions: [{ card_id: "card-1", x: 100, y: 25 }] },
      {
        kind: "move_notes",
        positions: [{ note_id: "annotation-1", x: 125, y: 25 }],
      },
    ]);
  });

  it("moves an empty frame by the corner the document keeps for it", () => {
    const commands = graphCommandsFromCellMovesForDocument(canvas, [
      at("graph:idle", 2),
    ]);

    expect(commands).toEqual([
      {
        kind: "move_empty_graph",
        graph_id: "idle",
        position: { x: 50, y: 25 },
      },
    ]);
  });

  it("adds the change of Graph a drop makes to the same batch", () => {
    const commands = graphCommandsFromCellMovesForDocument(
      canvas,
      [at("loose", 2), at("card-1", 8)],
      { cardIds: ["loose", "card-1"], graphId: "idle" },
    );

    const after = commands.reduce(applyGraphCommandNormalized, canvas);

    expect(commands.map(({ kind }) => kind)).toEqual([
      "move_nodes",
      "move_cards",
      "assign_to_graph",
    ]);
    expect(after.nodes.find(({ id }) => id === "loose")?.graph_id).toBe("idle");
    expect(after.cards[0]?.graph_id).toBe("idle");
  });

  it("lets no call into a Graph it would lead back to", () => {
    const into = (cardId: string, graphId: string | null) =>
      canAssignToGraph(canvas, { cardIds: [cardId], graphId });

    // `report` calls `ocr`, so neither may hold a call of `report`.
    expect(into("loose-call", "report")).toBe(false);
    expect(into("loose-call", "ocr")).toBe(false);
    expect(into("loose-call", "idle")).toBe(true);
    expect(into("call", null)).toBe(true);
    expect(into("loose", "ocr")).toBe(true);
  });
});

describe("commands of a removal", () => {
  it("takes steps, cards and notes, and leaves a frame to be asked about", () => {
    const commands = graphCommandsFromCellDeleteForDocument(
      canvas,
      ["graph:ocr", "ocr", "card-1", "annotation-1"],
      [],
    );

    expect(commands).toEqual([
      { kind: "remove_nodes", node_ids: ["ocr"] },
      { kind: "remove_cards", card_ids: ["card-1"] },
      { kind: "remove_notes", note_ids: ["annotation-1"] },
    ]);
  });
});

describe("the role of a held value", () => {
  it("is there to ask about only for a step in a Graph", () => {
    expect(originRoleInGraph(canvas, "held")).toEqual({
      role: "example",
      graphName: "ocr",
    });
    expect(originRoleInGraph(canvas, "beside")).toBeNull();
    expect(originRoleInGraph(canvas, "gone")).toBeNull();
  });

  it("changes without touching how the value is mapped", () => {
    const [command] = graphCommandsFromOriginRole("held", "constant");

    const after = applyGraphCommandNormalized(canvas, command!);

    expect(after.origins[0]).toMatchObject({
      role: "constant",
      collection_mode: "map",
      value: VALUE,
    });
  });
});
