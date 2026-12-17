import { describe, expect, it } from "vitest";

import type { ArtifactRef, ArtifactTypeSpec, SavedGraphNode } from "@/lib/api";

import type { GraphCommand } from "../../authoring/graph-document";
import {
  createWorkflowNodeData,
  type WorkflowEdge,
  type WorkflowNode,
} from "../../authoring/types";
import { artifactPortFixture, nodeSpecFixture } from "../../test-fixtures";
import type { ArtifactViewerEdge } from "../../artifacts/artifact-viewer";

import type { TablePayloadColumn } from "./decision-queue-model";
import {
  buildTableReviewInsertPlan,
  resolveSuggestedDecisionConfig,
  resolveTableReviewAnchor,
  sameTableReviewScope,
  shouldIncludeRankingPort,
} from "./start-table-review-model";
import {
  GEO_MAP_DOCUMENT_TYPE_ID,
  TABLE_APPLY_DECISIONS_OPERATOR_ID,
} from "./stage-sources";
import type { PaneSource } from "./stage-types";

function port(name: string, direction: "input" | "output", typeId: string) {
  return artifactPortFixture({
    name,
    direction,
    artifact_type: { id: typeId, schema_version: 1 },
  });
}

function step(
  id: string,
  operatorId: string,
  options: {
    readonly inputs?: readonly string[];
    readonly outputs?: Readonly<Record<string, string>>;
  } = {},
): WorkflowNode {
  const spec = nodeSpecFixture({
    operator_id: operatorId,
    title: id,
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
): WorkflowEdge {
  return {
    id,
    source,
    sourcePort,
    target,
    targetPort,
    data: { enabled: true, collectionMode: "direct", conversionPath: [] },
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

const TYPES = [
  { key: { id: "table.data", schema_version: 1 }, preview_kind: "table" },
  {
    key: { id: GEO_MAP_DOCUMENT_TYPE_ID, schema_version: 1 },
    preview_kind: "map",
  },
] as unknown as ArtifactTypeSpec[];

const TABLE = step("table", "table.import", {
  outputs: { table: "table.data" },
});
const MAP = step("mapper", "gis.from_table", {
  outputs: { map: GEO_MAP_DOCUMENT_TYPE_ID },
});
const SINK = step("sink", "table.widen", { inputs: ["items"] });
const MATCH = step("match", "table.match_places", {
  inputs: ["items"],
  outputs: { matched: "table.data", alternatives: "table.data" },
});

const ARTIFACT: ArtifactRef = {
  artifact_id: "art-1",
  artifact_type: "table.data",
  schema_version: 1,
  content_hash: null,
};

function reviewNode(
  id: string,
  config: Record<string, unknown> = {},
): SavedGraphNode {
  return {
    id,
    kind: "builtin",
    operator_id: TABLE_APPLY_DECISIONS_OPERATOR_ID,
    operator_version: 1,
    position: { x: 0, y: 0 },
    artifact_type_bindings: [],
    input_plugs: [],
    config,
  };
}

function addEdgeCommand(command: GraphCommand | undefined) {
  if (command?.kind !== "add_edge")
    throw new Error(`expected add_edge, got ${command?.kind}`);
  return command.edge;
}

const COLUMNS: readonly TablePayloadColumn[] = [
  { id: "seat_id", title: "Seat", value_type: "text" },
  { id: "name", title: "Name", value_type: "text" },
  { id: "longitude", title: "Longitude", value_type: "number" },
  { id: "latitude", title: "Latitude", value_type: "number" },
];

describe("resolveTableReviewAnchor", () => {
  it("anchors an output source on its own step and port", () => {
    expect(
      resolveTableReviewAnchor(
        { kind: "output", nodeId: "n1", port: "table" },
        [],
      ),
    ).toEqual({
      anchorId: "n1",
      itemsSourceNodeId: "n1",
      itemsSourcePort: "table",
      sourceCardId: null,
    });
  });

  it("anchors a card on the step feeding it and reads that port", () => {
    const viewerEdges = [cardFeed("v1", "n1", "c1", "table")];
    expect(
      resolveTableReviewAnchor({ kind: "card", cardId: "c1" }, viewerEdges),
    ).toEqual({
      anchorId: "n1",
      itemsSourceNodeId: "n1",
      itemsSourcePort: "table",
      sourceCardId: "c1",
    });
  });

  it("anchors a card with no feed on the card itself, with no items port", () => {
    expect(
      resolveTableReviewAnchor({ kind: "card", cardId: "c1" }, []),
    ).toEqual({
      anchorId: "c1",
      itemsSourceNodeId: null,
      itemsSourcePort: null,
      sourceCardId: "c1",
    });
  });

  it("reads no items port from a feed without a source port name", () => {
    const viewerEdges: ArtifactViewerEdge[] = [
      { id: "v2", source: "n1", target: "c1" },
    ];
    expect(
      resolveTableReviewAnchor({ kind: "card", cardId: "c1" }, viewerEdges),
    ).toEqual({
      anchorId: "n1",
      itemsSourceNodeId: null,
      itemsSourcePort: null,
      sourceCardId: "c1",
    });
  });

  it("refuses sources that hold no table output", () => {
    const unsupported: PaneSource[] = [
      { kind: "flow" },
      { kind: "node", nodeId: "n1" },
      { kind: "artifact", ref: ARTIFACT },
      { kind: "chooser" },
      { kind: "decision-queue", nodeId: "n1" },
      { kind: "review-slot", role: "source" },
    ];
    for (const source of unsupported) {
      expect(resolveTableReviewAnchor(source, [])).toBeNull();
    }
  });
});

describe("resolveSuggestedDecisionConfig", () => {
  it("suggests the column bindings and a unique safe key", () => {
    const rows = [
      { seat_id: "a", name: "Alpha", longitude: 1, latitude: 2 },
      { seat_id: "b", name: "Beta", longitude: 3, latitude: 4 },
    ];
    expect(resolveSuggestedDecisionConfig(COLUMNS, rows)).toEqual({
      key_column: "seat_id",
      label_column: "name",
      lon_column: "longitude",
      lat_column: "latitude",
    });
  });

  it("keeps the suggested key when no sample rows are available", () => {
    expect(resolveSuggestedDecisionConfig(COLUMNS, undefined)).toMatchObject({
      key_column: "seat_id",
    });
  });

  it("drops key_column when no column is a unique key", () => {
    const columns: readonly TablePayloadColumn[] = [
      { id: "seat_id", title: "Seat", value_type: "text" },
    ];
    const rows = [{ seat_id: "a" }, { seat_id: "a" }];
    const config = resolveSuggestedDecisionConfig(columns, rows);
    expect("key_column" in config).toBe(false);
    expect(config).toEqual({});
  });

  it("suggests reference_id as the key of a match_places output", () => {
    const columns: readonly TablePayloadColumn[] = [
      { id: "match_id", title: "Match", value_type: "text" },
      { id: "match_status", title: "Status", value_type: "text" },
      { id: "reference_id", title: "Reference", value_type: "text" },
    ];
    const rows = [
      { match_id: "m1", match_status: "ok", reference_id: "r1" },
      { match_id: "m2", match_status: "ok", reference_id: "r2" },
    ];
    expect(resolveSuggestedDecisionConfig(columns, rows).key_column).toBe(
      "reference_id",
    );
  });
});

describe("shouldIncludeRankingPort", () => {
  const producer = step("match", "table.match_places", {
    outputs: { matched: "table.data", alternatives: "table.data" },
  }).data.spec;

  it("includes the ranking port for a matched match_places output keyed on reference_id", () => {
    expect(shouldIncludeRankingPort(producer, "matched", "reference_id")).toBe(
      true,
    );
  });

  it("excludes it for any other port, key, producer or missing alternatives output", () => {
    expect(shouldIncludeRankingPort(producer, "matches", "reference_id")).toBe(
      false,
    );
    expect(shouldIncludeRankingPort(producer, "matched", "seat_id")).toBe(
      false,
    );
    expect(shouldIncludeRankingPort(producer, "matched", undefined)).toBe(
      false,
    );
    expect(
      shouldIncludeRankingPort(
        step("match", "table.match_places", {
          outputs: { matched: "table.data" },
        }).data.spec,
        "matched",
        "reference_id",
      ),
    ).toBe(false);
    expect(
      shouldIncludeRankingPort(
        step("other", "table.import", {
          outputs: { matched: "table.data", alternatives: "table.data" },
        }).data.spec,
        "matched",
        "reference_id",
      ),
    ).toBe(false);
    expect(shouldIncludeRankingPort(undefined, "matched", "reference_id")).toBe(
      false,
    );
    expect(shouldIncludeRankingPort(null, "matched", "reference_id")).toBe(
      false,
    );
  });
});

describe("sameTableReviewScope", () => {
  const started = { workspaceId: "ws", projectId: "p1", graphId: "g1" };

  it("accepts an unchanged session", () => {
    expect(sameTableReviewScope(started, { ...started })).toBe(true);
  });

  it("rejects a different graph, project or workspace", () => {
    expect(sameTableReviewScope(started, { ...started, graphId: "g2" })).toBe(
      false,
    );
    expect(sameTableReviewScope(started, { ...started, projectId: "p2" })).toBe(
      false,
    );
    expect(sameTableReviewScope(started, { ...started, projectId: null })).toBe(
      false,
    );
    expect(
      sameTableReviewScope(started, { ...started, workspaceId: "ws2" }),
    ).toBe(false);
  });
});

describe("buildTableReviewInsertPlan", () => {
  const outputAnchor = resolveTableReviewAnchor(
    { kind: "output", nodeId: "table", port: "table" },
    [],
  );
  if (!outputAnchor) throw new Error("expected an anchor");

  it("inserts the step inline behind an output source and rewires downstream edges", () => {
    const newNode = reviewNode("decide", { key_column: "seat_id" });
    const plan = buildTableReviewInsertPlan({
      newNode,
      anchor: outputAnchor,
      artifact: ARTIFACT,
      nodes: [TABLE, SINK],
      edges: [edge("e1", "table", "table", "sink", "items")],
      viewers: [],
      viewerEdges: [],
      registry: { artifact_types: TYPES },
      openMapPaneInStage: null,
      keyColumn: "seat_id",
    });
    expect(plan.commands.map((command) => command.kind)).toEqual([
      "add_node",
      "add_edge",
      "remove_edges",
      "add_edge",
    ]);
    const [addNode, itemsEdge, remove, rewired] = plan.commands;
    expect(addNode).toEqual({ kind: "add_node", node: newNode });
    expect(addEdgeCommand(itemsEdge)).toMatchObject({
      from_node: "table",
      from_port: "table",
      to_node: "decide",
      to_port: "items",
    });
    expect(remove).toEqual({ kind: "remove_edges", edge_ids: ["e1"] });
    expect(addEdgeCommand(rewired)).toMatchObject({
      from_node: "decide",
      from_port: "resolved",
      to_node: "sink",
      to_port: "items",
    });
    // No map anywhere in the graph: the queue opens alone.
    expect(plan.companion).toBeNull();
  });

  it("feeds the candidates port from a match_places alternatives output", () => {
    const matchAnchor = resolveTableReviewAnchor(
      { kind: "output", nodeId: "match", port: "matched" },
      [],
    );
    if (!matchAnchor) throw new Error("expected an anchor");
    const plan = buildTableReviewInsertPlan({
      newNode: reviewNode("decide"),
      anchor: matchAnchor,
      artifact: ARTIFACT,
      nodes: [MATCH],
      edges: [],
      viewers: [],
      viewerEdges: [],
      registry: { artifact_types: TYPES },
      openMapPaneInStage: null,
      keyColumn: "reference_id",
    });
    const ports = plan.commands
      .filter((command) => command.kind === "add_edge")
      .map((command) => addEdgeCommand(command).to_port);
    expect(ports).toEqual(["items", "candidates"]);
    const candidates = plan.commands[2];
    expect(addEdgeCommand(candidates)).toMatchObject({
      from_node: "match",
      from_port: "alternatives",
      to_node: "decide",
      to_port: "candidates",
    });
  });

  it("omits the candidates port when the key is not reference_id", () => {
    const matchAnchor = resolveTableReviewAnchor(
      { kind: "output", nodeId: "match", port: "matched" },
      [],
    );
    if (!matchAnchor) throw new Error("expected an anchor");
    const plan = buildTableReviewInsertPlan({
      newNode: reviewNode("decide"),
      anchor: matchAnchor,
      artifact: ARTIFACT,
      nodes: [MATCH],
      edges: [],
      viewers: [],
      viewerEdges: [],
      registry: { artifact_types: TYPES },
      openMapPaneInStage: null,
      keyColumn: "seat_id",
    });
    const ports = plan.commands
      .filter((command) => command.kind === "add_edge")
      .map((command) => addEdgeCommand(command).to_port);
    expect(ports).toEqual(["items"]);
  });

  it("adds an origin, not an edge, for a card with no feed behind it", () => {
    const cardAnchor = resolveTableReviewAnchor(
      { kind: "card", cardId: "c1" },
      [],
    );
    if (!cardAnchor) throw new Error("expected an anchor");
    const plan = buildTableReviewInsertPlan({
      newNode: reviewNode("decide"),
      anchor: cardAnchor,
      artifact: ARTIFACT,
      nodes: [],
      edges: [],
      viewers: [],
      viewerEdges: [],
      registry: { artifact_types: TYPES },
      openMapPaneInStage: null,
      keyColumn: undefined,
    });
    expect(plan.commands.map((command) => command.kind)).toEqual([
      "add_node",
      "add_origin",
    ]);
    expect(plan.commands[1]).toMatchObject({
      kind: "add_origin",
      origin: {
        to_node: "decide",
        to_port: "items",
        value: ARTIFACT,
        source_card_ids: ["c1"],
      },
    });
  });

  it("prefers the map pane already open in the Stage as the companion", () => {
    const openMap: PaneSource = { kind: "card", cardId: "card-open" };
    const plan = buildTableReviewInsertPlan({
      newNode: reviewNode("decide"),
      anchor: outputAnchor,
      artifact: ARTIFACT,
      nodes: [TABLE, MAP],
      edges: [edge("e2", "table", "table", "mapper", "items")],
      viewers: [],
      viewerEdges: [],
      registry: { artifact_types: TYPES },
      openMapPaneInStage: openMap,
      keyColumn: undefined,
    });
    expect(plan.companion).toEqual(openMap);
  });

  it("finds the companion map beside the items branch through the pending items edge", () => {
    const plan = buildTableReviewInsertPlan({
      newNode: reviewNode("decide"),
      anchor: outputAnchor,
      artifact: ARTIFACT,
      nodes: [TABLE, MAP],
      edges: [edge("e2", "table", "table", "mapper", "items")],
      viewers: [],
      viewerEdges: [],
      registry: { artifact_types: TYPES },
      openMapPaneInStage: null,
      keyColumn: undefined,
    });
    expect(plan.companion).toEqual<PaneSource>({
      kind: "output",
      nodeId: "mapper",
      port: "map",
    });
  });

  it("uses deterministic ids from createId for edges and origins", () => {
    let counter = 0;
    const createId = () => `id-${(counter += 1)}`;
    const cardAnchor = resolveTableReviewAnchor(
      { kind: "card", cardId: "c1" },
      [],
    );
    if (!cardAnchor) throw new Error("expected an anchor");
    const plan = buildTableReviewInsertPlan({
      newNode: reviewNode("decide"),
      anchor: cardAnchor,
      artifact: ARTIFACT,
      nodes: [],
      edges: [],
      viewers: [],
      viewerEdges: [],
      registry: null,
      openMapPaneInStage: null,
      keyColumn: undefined,
      createId,
    });
    expect(plan.commands[1]).toMatchObject({
      kind: "add_origin",
      origin: { id: "origin-id-1" },
    });
  });
});
