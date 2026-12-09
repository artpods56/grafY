import { describe, expect, it } from "vitest";

import type { ArtifactTypeSpec } from "@/lib/api";

import type { WorkflowEdge, WorkflowNode } from "../../authoring/types";
import { createWorkflowNodeData } from "../../authoring/types";
import { nodeSpecFixture, artifactPortFixture } from "../../test-fixtures";
import type {
  ArtifactViewerEdge,
  ArtifactViewerNode,
} from "../../artifacts/artifact-viewer";

import {
  findCompanionMapSourceForDecisionNode,
  stageSourceOptions,
  TABLE_APPLY_DECISIONS_OPERATOR_ID,
} from "./stage-sources";
import type { PaneSource } from "./stage-types";

const TYPES = [
  { key: { id: "table.data", schema_version: 1 }, preview_kind: "table" },
  { key: { id: "gis.map_document", schema_version: 1 }, preview_kind: "map" },
  { key: { id: "scalar.text", schema_version: 1 }, preview_kind: "text" },
] as unknown as ArtifactTypeSpec[];

const REGISTRY = { artifact_types: TYPES };

function port(
  name: string,
  direction: "input" | "output",
  typeId: string | null,
) {
  return artifactPortFixture({
    name,
    direction,
    artifact_type: typeId
      ? { id: typeId, schema_version: 1 }
      : { id: "scalar.text", schema_version: 1 },
  });
}

function step(
  id: string,
  operatorId: string,
  options: {
    readonly inputs?: readonly string[];
    readonly outputs?: Readonly<Record<string, string | null>>;
  } = {},
): WorkflowNode {
  const spec = nodeSpecFixture({
    operator_id: operatorId,
    title: `“${id}”`,
    inputs: (options.inputs ?? []).map((name) =>
      port(name, "input", "table.data"),
    ),
    outputs: Object.entries(options.outputs ?? {}).map(([name, typeId]) =>
      port(name, "output", typeId),
    ),
  });
  return { id, position: { x: 0, y: 0 }, data: createWorkflowNodeData(spec) };
}

function edge(
  id: string,
  source: string,
  sourcePort: string,
  target: string,
  targetPort: string,
  enabled = true,
): WorkflowEdge {
  return {
    id,
    source,
    sourcePort,
    target,
    targetPort,
    data: { enabled, collectionMode: "direct", conversionPath: [] },
  };
}

function card(id: string, title: string): ArtifactViewerNode {
  return {
    id,
    position: { x: 0, y: 0 },
    data: { layout: null, mode: null, title, artifactRef: null },
  };
}

function cardFeed(
  id: string,
  nodeId: string,
  cardId: string,
  portName: string,
): ArtifactViewerEdge {
  return {
    id,
    source: nodeId,
    target: cardId,
    data: { sourcePortName: portName },
  };
}

const DECISION = step("decide", TABLE_APPLY_DECISIONS_OPERATOR_ID, {
  inputs: ["items", "decisions"],
  outputs: { resolved: "table.data", decisions: "table.data" },
});
const TABLE = step("table", "table.import", {
  outputs: { table: "table.data" },
});
const MAP = step("mapper", "gis.from_table", {
  outputs: { map: "gis.map_document" },
});
const TEXT = step("writer", "text.join", { outputs: { text: "scalar.text" } });

describe("stageSourceOptions", () => {
  it("offers a queue only on the step that holds decisions", () => {
    const options = stageSourceOptions({
      nodes: [DECISION, TABLE],
      edges: [],
      viewers: [],
    });
    const queues = options.filter(
      (option) => option.source.kind === "decision-queue",
    );
    expect(queues).toEqual([
      {
        id: "decision-queue:decide",
        group: "steps",
        mark: { kind: "decisions" },
        label: "Review decisions",
        detail: "“decide”",
        source: { kind: "decision-queue", nodeId: "decide" },
      },
    ]);
    // The step itself stays openable, settings and all.
    expect(options.map((option) => option.id)).toContain("node:decide");
  });

  it("names an output row by its step, so it points at the canvas element", () => {
    const options = stageSourceOptions({
      nodes: [TABLE],
      edges: [],
      viewers: [],
    });
    expect(options).toEqual([
      {
        id: "output:table:table",
        group: "outputs",
        mark: { kind: "artifact", artifactTypeId: "table.data" },
        label: "“table”",
        detail: "table",
        source: { kind: "output", nodeId: "table", port: "table" },
      },
      {
        id: "node:table",
        group: "steps",
        mark: { kind: "settings" },
        label: "“table”",
        source: { kind: "node", nodeId: "table" },
      },
    ]);
  });

  it("lists steps in the graph's topological order, like the Steps panel", () => {
    const options = stageSourceOptions({
      nodes: [MAP, DECISION, TABLE],
      edges: [edge("e1", "table", "table", "decide", "items")],
      viewers: [],
    });
    expect(
      options
        .filter((option) => option.group === "outputs")
        .map((option) => option.id),
    ).toEqual([
      "output:mapper:map",
      "output:table:table",
      "output:decide:resolved",
      "output:decide:decisions",
    ]);
  });
});

describe("findCompanionMapSourceForDecisionNode", () => {
  const none = { nodes: [], edges: [], viewers: [], registry: REGISTRY };

  it("returns null when the Graph makes no map", () => {
    expect(
      findCompanionMapSourceForDecisionNode({
        ...none,
        nodeId: "decide",
        nodes: [DECISION, TABLE],
        edges: [edge("e1", "table", "table", "decide", "items")],
      }),
    ).toBeNull();
  });

  it("prefers the card the step's own result feeds", () => {
    const companion = findCompanionMapSourceForDecisionNode({
      ...none,
      nodeId: "decide",
      nodes: [DECISION, MAP],
      edges: [edge("e1", "decide", "resolved", "mapper", "items")],
      viewers: [card("card-map", "Map")],
      viewerEdges: [cardFeed("v1", "mapper", "card-map", "map")],
    });
    expect(companion).toEqual({ kind: "card", cardId: "card-map" });
  });

  it("takes a downstream step's map output when it drew no card", () => {
    expect(
      findCompanionMapSourceForDecisionNode({
        ...none,
        nodeId: "decide",
        nodes: [DECISION, MAP],
        edges: [edge("e1", "decide", "resolved", "mapper", "items")],
      }),
    ).toEqual({ kind: "output", nodeId: "mapper", port: "map" });
  });

  it("falls back to the map built from the same items table", () => {
    const companion = findCompanionMapSourceForDecisionNode({
      ...none,
      nodeId: "decide",
      nodes: [DECISION, TABLE, MAP],
      edges: [
        edge("e1", "table", "table", "decide", "items"),
        edge("e2", "table", "table", "mapper", "items"),
      ],
    });
    expect(companion).toEqual<PaneSource>({
      kind: "output",
      nodeId: "mapper",
      port: "map",
    });
  });

  it("takes the items producer's own map before an unrelated one", () => {
    const OTHER = step("other", "gis.other", {
      outputs: { map: "gis.map_document" },
    });
    const WIDE = step("wide", "table.widen", {
      outputs: { map: "gis.map_document" },
    });
    expect(
      findCompanionMapSourceForDecisionNode({
        ...none,
        nodeId: "decide",
        nodes: [DECISION, OTHER, WIDE, TABLE],
        edges: [
          edge("e1", "table", "table", "decide", "items"),
          edge("e2", "table", "table", "wide", "items"),
        ],
        // The unrelated map is the one already drawn as a card.
        viewers: [card("card-other", "Other map")],
        viewerEdges: [cardFeed("v1", "other", "card-other", "map")],
      }),
    ).toEqual({ kind: "output", nodeId: "wide", port: "map" });
  });

  it("ignores a disabled edge to the map", () => {
    expect(
      findCompanionMapSourceForDecisionNode({
        ...none,
        nodeId: "decide",
        nodes: [DECISION, TEXT, MAP],
        edges: [
          edge("e1", "decide", "resolved", "writer", "items", false),
          edge("e2", "writer", "text", "mapper", "items"),
        ],
      }),
    ).toEqual({ kind: "output", nodeId: "mapper", port: "map" });
  });

  it("reads a card that holds a map with no edge behind it", () => {
    const held: ArtifactViewerNode = {
      ...card("card-held", "Held map"),
      data: {
        layout: null,
        mode: null,
        title: "Held map",
        artifactRef: {
          artifact_id: "art-map",
          artifact_type: "gis.map_document",
          schema_version: 1,
        },
      },
    };
    expect(
      findCompanionMapSourceForDecisionNode({
        ...none,
        nodeId: "decide",
        nodes: [DECISION],
        viewers: [held],
      }),
    ).toEqual({ kind: "card", cardId: "card-held" });
  });

  it("prefers a downstream map over an unrelated standalone map card", () => {
    const held: ArtifactViewerNode = {
      ...card("card-held", "Held map"),
      data: {
        layout: null,
        mode: null,
        title: "Held map",
        artifactRef: {
          artifact_id: "art-map",
          artifact_type: "gis.map_document",
          schema_version: 1,
        },
      },
    };
    expect(
      findCompanionMapSourceForDecisionNode({
        ...none,
        nodeId: "decide",
        nodes: [DECISION, MAP],
        edges: [edge("e1", "decide", "resolved", "mapper", "items")],
        viewers: [held],
      }),
    ).toEqual({ kind: "output", nodeId: "mapper", port: "map" });
  });
});
