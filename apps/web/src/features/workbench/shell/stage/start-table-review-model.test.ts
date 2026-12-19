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

import {
  suggestDecisionColumnPatch,
  type ReviewHints,
} from "../../config-ui/table-columns";
import type { TablePayloadColumn } from "./decision-queue-model";
import {
  buildTableReviewInsertPlan,
  resolveSuggestedDecisionConfig,
  resolveTableReviewAnchor,
  sameTableReviewScope,
  tableReviewHints,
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
    readonly hints?: Record<string, ReviewHints>;
  } = {},
): WorkflowNode {
  const spec = nodeSpecFixture({
    operator_id: operatorId,
    title: id,
    inputs: (options.inputs ?? []).map((name) =>
      port(name, "input", "table.data"),
    ),
    outputs: Object.entries(options.outputs ?? {}).map(([name, typeId]) => ({
      ...port(name, "output", typeId),
      review: options.hints?.[name],
    })),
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
const HINTS = {
  key_column: "reference_id",
  candidate_port: "proposals",
  candidate_key_column: "target",
  candidate_id_column: "choice",
  ignored_item_columns: ["count"],
  ignored_candidate_columns: ["metadata"],
};
const MATCH = step("match", "external.producer", {
  hints: { matched: HINTS },
  inputs: ["items"],
  outputs: { matched: "table.data", proposals: "table.data" },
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

  it("uses the same evidence-aware identity ranking as Auto-fill", () => {
    const columns: TablePayloadColumn[] = [
      {
        id: "id",
        title: "ID",
        value_type: "integer",
        identity_hint: "ordinal",
      },
      {
        id: "run",
        title: "Run",
        value_type: "text",
        identity_hint: "run_metadata",
      },
      {
        id: "fingerprint",
        title: "Digest",
        value_type: "text",
        identity_hint: "content_hash",
      },
      {
        id: "stable",
        title: "Stable",
        value_type: "text",
        identity_hint: "natural_key",
      },
    ];
    const rows = [
      { id: 1, run: "x", fingerprint: "a", stable: "first" },
      { id: 2, run: "y", fingerprint: "b", stable: "second" },
    ];
    for (const key of ["stable", "fingerprint", undefined]) {
      const auto = suggestDecisionColumnPatch(columns, {}, rows);
      const start = resolveSuggestedDecisionConfig(columns, rows);
      expect(start.key_column).toBe(key);
      expect(auto.key_column).toBe(key);
      expect(start.ignored_item_columns).toEqual(["id"]);
      columns.pop();
    }
  });

  it("keeps joins and applies defaults and ordinals on their own ports", () => {
    const columns: TablePayloadColumn[] = [
      {
        id: "choice",
        title: "Choice",
        value_type: "text",
        identity_hint: "natural_key",
      },
      {
        id: "reference_id",
        title: "Reference",
        value_type: "text",
        identity_hint: "natural_key",
      },
      { id: "count", title: "Count", value_type: "integer" },
      {
        id: "index",
        title: "Index",
        value_type: "integer",
        identity_hint: "ordinal",
      },
    ];
    const candidates: TablePayloadColumn[] = [
      {
        id: "position",
        title: "Position",
        value_type: "integer",
        identity_hint: "ordinal",
      },
      { id: "metadata", title: "Metadata", value_type: "text" },
    ];
    expect(
      suggestDecisionColumnPatch(columns, {}, undefined, HINTS).key_column,
    ).toBe("reference_id");
    expect(
      resolveSuggestedDecisionConfig(columns, undefined, HINTS, candidates),
    ).toMatchObject({
      key_column: "reference_id",
      candidate_key_column: "target",
      candidate_id_column: "choice",
      ignored_item_columns: ["count", "index"],
      ignored_candidate_columns: ["metadata", "position"],
    });
  });
});

describe("tableReviewHints", () => {
  const anchor = {
    anchorId: "match",
    itemsSourceNodeId: "match",
    itemsSourcePort: "matched",
    sourceCardId: null,
  };
  it("reads only the selected output and ignores a missing companion", () => {
    expect(tableReviewHints([MATCH], anchor)).toEqual(HINTS);
    expect(
      tableReviewHints([MATCH], { ...anchor, itemsSourcePort: "other" }),
    ).toBeUndefined();
    const missing = step("match", "external", {
      outputs: { matched: "table.data" },
      hints: { matched: HINTS },
    });
    expect(tableReviewHints([missing], anchor)?.candidate_port).toBeNull();
    const undeclared = step("match", "table.match_places", {
      outputs: { matched: "table.data", alternatives: "table.data" },
    });
    expect(tableReviewHints([undeclared], anchor)).toBeUndefined();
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

  it("feeds the candidates port from the declared output", () => {
    const matchAnchor = resolveTableReviewAnchor(
      { kind: "output", nodeId: "match", port: "matched" },
      [],
    );
    if (!matchAnchor) throw new Error("expected an anchor");
    const plan = buildTableReviewInsertPlan({
      newNode: reviewNode("decide", { key_column: "reference_id" }),
      anchor: matchAnchor,
      artifact: ARTIFACT,
      nodes: [MATCH],
      edges: [],
      viewers: [],
      viewerEdges: [],
      registry: { artifact_types: TYPES },
      openMapPaneInStage: null,
    });
    const ports = plan.commands
      .filter((command) => command.kind === "add_edge")
      .map((command) => addEdgeCommand(command).to_port);
    expect(ports).toEqual(["items", "candidates"]);
    const candidates = plan.commands[2];
    expect(addEdgeCommand(candidates)).toMatchObject({
      from_node: "match",
      from_port: "proposals",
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
      newNode: reviewNode("decide", { key_column: "seat_id" }),
      anchor: matchAnchor,
      artifact: ARTIFACT,
      nodes: [MATCH],
      edges: [],
      viewers: [],
      viewerEdges: [],
      registry: { artifact_types: TYPES },
      openMapPaneInStage: null,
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
      createId,
    });
    expect(plan.commands[1]).toMatchObject({
      kind: "add_origin",
      origin: { id: "origin-id-1" },
    });
  });
});
