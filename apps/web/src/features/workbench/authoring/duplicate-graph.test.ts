import { describe, expect, it } from "vitest";

import { duplicateGraphCommands } from "./duplicate-graph";
import {
  applyGraphCommandNormalized,
  authoredGraphDocument,
  emptyCanvasDocument,
  type AuthoredGraphDocument,
} from "./graph-document";
import { frameCorner, graphMembers } from "./graph-frames";

function step(id: string, graphId: string | null, x: number) {
  return {
    id,
    graph_id: graphId,
    kind: "builtin" as const,
    operator_id: "demo.step",
    operator_version: 1,
    position: { x, y: 0 },
    config: { name: id },
    input_plugs: [],
    refresh_generation: 2,
    artifact_type_bindings: [],
  };
}

function wire(id: string, from: string, to: string) {
  return {
    id,
    from_node: from,
    from_port: "out",
    to_node: to,
    to_port: "in",
    to_plug: null,
    enabled: true,
    collection_mode: "direct" as const,
    conversion_path: [],
  };
}

function card(id: string, graphId: string | null, nodeId: string) {
  return {
    id,
    graph_id: graphId,
    position: { x: 0, y: 200 },
    source: { kind: "output" as const, node_id: nodeId, port: "out" },
    layout: null,
    mode: null,
  };
}

const canvas: AuthoredGraphDocument = authoredGraphDocument({
  name: "Archive",
  document: {
    ...emptyCanvasDocument(),
    graphs: [{ id: "reports", name: "Reports", color: "#EF4444" }],
    nodes: [
      step("outside", null, -500),
      step("first", "reports", 0),
      step("last", "reports", 300),
    ],
    edges: [wire("in", "outside", "first"), wire("through", "first", "last")],
    origins: [
      {
        id: "origin-1",
        to_node: "last",
        to_port: "title",
        to_plug: null,
        role: "constant",
        value: {
          artifact_id: "00000000-0000-4000-8000-000000000001",
          artifact_type: "scalar.text",
          schema_version: 1,
        },
        source_card_ids: ["card-first"],
        collection_mode: "direct",
        conversion_path: [],
      },
    ],
    cards: [
      card("card-first", "reports", "first"),
      card("card-outside", "reports", "outside"),
    ],
    bindings: [
      {
        id: "card-binding-1",
        source_card_id: "card-first",
        target_card_id: "card-outside",
        mappings: [],
        effects: ["filter"],
        empty_selection: "show_all",
      },
    ],
    notes: [
      {
        id: "annotation-1",
        graph_id: "reports",
        position: { x: 0, y: 400 },
        layout: { width: 200, height: 100 },
        text: "Check",
        color: "#475569",
      },
    ],
  },
});

function withCopy(): AuthoredGraphDocument {
  return duplicateGraphCommands(canvas, "reports", "copy", {
    x: 1000,
    y: 1000,
  }).reduce(applyGraphCommandNormalized, canvas);
}

describe("duplicateGraphCommands", () => {
  it("draws the copy at the asked place and leaves the source as it was", () => {
    const next = withCopy();

    const copy = graphMembers(next, "copy");
    expect(next.graphs.at(-1)).toMatchObject({
      id: "copy",
      name: "Reports copy",
      color: "#EF4444",
    });
    expect(frameCorner(copy)).toEqual({ x: 1000, y: 1000 });
    expect(graphMembers(next, "reports")).toEqual(
      graphMembers(canvas, "reports"),
    );
  });

  it("ties the copies to each other, not to what they copy", () => {
    const next = withCopy();

    const { nodes, cards, notes } = graphMembers(next, "copy");
    const [first, last] = nodes;
    const [firstCard, outsideCard] = cards;
    expect(nodes.map((node) => node.config)).toEqual([
      { name: "first" },
      { name: "last" },
    ]);
    expect(notes.map((note) => note.text)).toEqual(["Check"]);
    // The wire from outside stays with the source: its port is an open input.
    expect(next.edges.slice(canvas.edges.length)).toEqual([
      expect.objectContaining({ from_node: first!.id, to_node: last!.id }),
    ]);
    expect(next.origins.at(-1)).toMatchObject({
      to_node: last!.id,
      source_card_ids: [firstCard!.id],
    });
    expect(next.bindings.at(-1)).toMatchObject({
      source_card_id: firstCard!.id,
      target_card_id: outsideCard!.id,
    });
    expect(firstCard!.source).toMatchObject({ node_id: first!.id });
    expect(outsideCard!.source).toMatchObject({ node_id: "outside" });
  });

  it("copies nothing when the Graph is gone", () => {
    const commands = duplicateGraphCommands(canvas, "gone", "copy", {
      x: 0,
      y: 0,
    });

    expect(commands).toEqual([]);
  });
});
