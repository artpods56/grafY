import {
  canvasOf,
  graphSteps,
  lookupGraph,
  lookupSpec,
  withStep,
} from "../../artifacts/presentation/live-tool-fixtures";
import { describe, expect, it } from "vitest";

import type { ArtifactTypeSpec } from "@/lib/api";

import type { WorkflowEdge, WorkflowNode } from "../../authoring/types";
import { createWorkflowNodeData } from "../../authoring/types";
import { nodeSpecFixture, artifactPortFixture } from "../../test-fixtures";
import type {
  ArtifactCardEdge,
  ArtifactCardNode,
} from "../../artifacts/card-presentation";

import {
  findCompanionMapSourceForDecisionNode,
  findDecisionNodeForTableSource,
  GEO_MAP_DOCUMENT_TYPE_ID,
  isMapPaneSource,
  isPlaceLookupStep,
  resolveStagePaneArtifactId,
  resolveStagePaneLineage,
  stageGraphArtifactIds,
  stageLineageArtifactIds,
  stageSourceOptions,
  TABLE_APPLY_DECISIONS_OPERATOR_ID,
} from "./stage-sources";
import { FLOW_PANE_OPTION } from "./pane-source-options";
import type { PaneSource } from "./stage-types";

const TYPES = [
  { key: { id: "table.data", schema_version: 1 }, preview_kind: "table" },
  { key: { id: "gis.map_document", schema_version: 1 }, preview_kind: "map" },
  { key: { id: "scalar.text", schema_version: 1 }, preview_kind: "text" },
  // The composed map, and the map-shaped things a Graph passes through on the
  // way to it. All three read as maps; only the first is one a pin lands on.
  {
    key: { id: GEO_MAP_DOCUMENT_TYPE_ID, schema_version: 1 },
    preview_kind: "map",
  },
  { key: { id: "geo.map_layer", schema_version: 1 }, preview_kind: "map" },
  {
    key: { id: "geo.feature_collection", schema_version: 1 },
    preview_kind: "map",
  },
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
    /** Inputs that are not tables, by their type. */
    readonly typedInputs?: Readonly<Record<string, string>>;
    readonly outputs?: Readonly<Record<string, string | null>>;
  } = {},
): WorkflowNode {
  const spec = nodeSpecFixture({
    operator_id: operatorId,
    title: `“${id}”`,
    inputs: [
      ...(options.inputs ?? []).map((name) =>
        port(name, "input", "table.data"),
      ),
      ...Object.entries(options.typedInputs ?? {}).map(([name, typeId]) =>
        port(name, "input", typeId),
      ),
    ],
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

function card(id: string, title: string): ArtifactCardNode {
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
): ArtifactCardEdge {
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

// The composed map, and the map-shaped steps a Graph passes through to reach it.
const DOC = GEO_MAP_DOCUMENT_TYPE_ID;
const PLACES = step("match_places", "llm.match_places", {
  outputs: { places: "table.data" },
});
const FEATURES = step("to_features_points", "gis.to_features", {
  outputs: { features: "geo.feature_collection" },
});
const LAYER = step("vector_layer", "gis.vector_layer", {
  outputs: { layer: "geo.map_layer" },
});
const COMPOSE = step("compose_map", "gis.compose_map", {
  outputs: { map: DOC },
});
const RASTER = step("raster_mosaic_layer", "gis.raster_mosaic", {
  outputs: { layer: "geo.map_layer" },
});

describe("stageSourceOptions", () => {
  it("says what feeds a step only when another step shares its title", () => {
    const shared = (id: string) => {
      const node = step(id, "gis.to_features", {
        inputs: ["table"],
        outputs: { features: "geo.feature_collection" },
      });
      return {
        ...node,
        data: {
          ...node.data,
          spec: { ...node.data.spec, title: "Table to features" },
        },
      };
    };
    const options = stageSourceOptions({
      nodes: [DECISION, shared("left"), shared("right"), TABLE],
      edges: [edge("e1", "decide", "resolved", "left", "table")],
      cards: [card("ocr", "Odczyty OCR")],
      origins: [
        { to_node: "right", to_port: "table", source_card_ids: ["ocr"] },
      ],
    });
    const detail = (id: string) =>
      options.find((option) => option.id === id)?.detail;
    expect(detail("output:left:features")).toBe("features · from “decide”");
    expect(detail("output:right:features")).toBe("features · from Odczyty OCR");
    // Unique titles keep the bare port name.
    expect(detail("output:table:table")).toBe("table");
    expect(detail("output:decide:resolved")).toBe("resolved");
  });

  it("offers a queue only on the step that holds decisions", () => {
    const options = stageSourceOptions({
      nodes: [DECISION, TABLE],
      edges: [],
      cards: [],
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

  it("offers a lookup answering with a table as a live-tool pane", () => {
    const lookup = step("lookup", "gis.geonames.lookup", {
      typedInputs: { name: "scalar.text", near: "geo.point" },
      outputs: { candidates: "table.data" },
    });
    const options = stageSourceOptions({
      nodes: [TABLE, lookup],
      edges: [],
      cards: [],
    });
    expect(
      options.filter((option) => option.source.kind === "live-tool"),
    ).toEqual([
      {
        id: "live-tool:lookup",
        group: "tools",
        mark: { kind: "artifact", artifactTypeId: "table.data" },
        label: "“lookup”",
        detail: "Search on request",
        source: { kind: "live-tool", nodeId: "lookup" },
      },
    ]);
    expect(isPlaceLookupStep(lookup)).toBe(true);
  });

  it("offers no lookup for a step that only reads and writes tables", () => {
    const tableSteps = [
      TABLE,
      DECISION,
      step("filter", "table.filter", {
        inputs: ["table"],
        outputs: { table: "table.data" },
      }),
      step("join", "table.join", {
        inputs: ["left", "right"],
        outputs: { table: "table.data" },
      }),
      step("apply", TABLE_APPLY_DECISIONS_OPERATOR_ID, {
        inputs: ["items", "decisions"],
        outputs: { resolved: "table.data" },
      }),
    ];
    const options = stageSourceOptions({
      nodes: tableSteps,
      edges: [],
      cards: [],
    });
    expect(options.filter((option) => option.group === "tools")).toEqual([]);
    for (const node of tableSteps) {
      expect(isPlaceLookupStep(node)).toBe(false);
    }
  });

  it("marks a sibling Graph's lookup with the type it answers with", () => {
    const options = stageSourceOptions({
      canvas: canvasOf([], [], [lookupGraph("atlas")]),
      nodes: [],
      edges: [],
      cards: [],
      registry: {
        nodes: [lookupSpec()],
        areas: [],
        tasks: [],
        packs: [],
        plugins: [],
        artifact_types: [],
        artifact_conversions: [],
      },
    });
    expect(
      options
        .filter((option) => option.group === "tools")
        .map((option) => option.mark),
    ).toEqual([{ kind: "artifact", artifactTypeId: "table.data" }]);
  });

  it("names an output row by its step, so it points at the canvas element", () => {
    const options = stageSourceOptions({
      nodes: [TABLE],
      edges: [],
      cards: [],
    });
    expect(options).toEqual([
      FLOW_PANE_OPTION,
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
      cards: [],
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
  const none = { nodes: [], edges: [], cards: [], registry: REGISTRY };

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
      cards: [card("card-map", "Map")],
      cardEdges: [cardFeed("v1", "mapper", "card-map", "map")],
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
        cards: [card("card-other", "Other map")],
        cardEdges: [cardFeed("v1", "other", "card-other", "map")],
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
    const held: ArtifactCardNode = {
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
        cards: [held],
      }),
    ).toEqual({ kind: "card", cardId: "card-held" });
  });

  it("prefers a downstream map over an unrelated standalone map card", () => {
    const held: ArtifactCardNode = {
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
        cards: [held],
      }),
    ).toEqual({ kind: "output", nodeId: "mapper", port: "map" });
  });
});

describe("findCompanionMapSourceForDecisionNode and map documents", () => {
  const none = { nodes: [], edges: [], cards: [], registry: REGISTRY };

  it("reads a composed map downstream through the layers that lead to it", () => {
    const companion = findCompanionMapSourceForDecisionNode({
      ...none,
      nodeId: "decide",
      nodes: [DECISION, FEATURES, LAYER, COMPOSE],
      edges: [
        edge("e1", "decide", "resolved", "to_features_points", "items"),
        edge("e2", "to_features_points", "features", "vector_layer", "items"),
        edge("e3", "vector_layer", "layer", "compose_map", "items"),
      ],
    });
    expect(companion).toEqual<PaneSource>({
      kind: "output",
      nodeId: "compose_map",
      port: "map",
    });
  });

  it("follows the items table's own branch to a composed map", () => {
    const companion = findCompanionMapSourceForDecisionNode({
      ...none,
      nodeId: "decide",
      nodes: [DECISION, PLACES, RASTER, FEATURES, LAYER, COMPOSE],
      edges: [
        edge("e1", "match_places", "places", "decide", "items"),
        // The unrelated raster is met first on every walk of this Graph.
        edge("e2", "match_places", "places", "raster_mosaic_layer", "items"),
        edge("e3", "match_places", "places", "to_features_points", "items"),
        edge("e4", "to_features_points", "features", "vector_layer", "items"),
        edge("e5", "vector_layer", "layer", "compose_map", "items"),
      ],
    });
    expect(companion).toEqual<PaneSource>({
      kind: "output",
      nodeId: "compose_map",
      port: "map",
    });
  });

  it("takes a composed map anywhere over the first layer the Graph makes", () => {
    const companion = findCompanionMapSourceForDecisionNode({
      ...none,
      nodeId: "decide",
      nodes: [DECISION, LAYER, COMPOSE],
    });
    expect(companion).toEqual<PaneSource>({
      kind: "output",
      nodeId: "compose_map",
      port: "map",
    });
  });

  it("prefers a composed map card over an intermediate layer card", () => {
    const companion = findCompanionMapSourceForDecisionNode({
      ...none,
      nodeId: "decide",
      nodes: [DECISION, LAYER, COMPOSE],
      edges: [
        edge("e1", "decide", "resolved", "vector_layer", "items"),
        edge("e2", "vector_layer", "layer", "compose_map", "items"),
      ],
      // The layer's card was drawn first, yet the composed map's card wins.
      cards: [card("card-layer", "Vector layer")],
      cardEdges: [cardFeed("v1", "vector_layer", "card-layer", "layer")],
    });
    expect(companion).toEqual<PaneSource>({
      kind: "output",
      nodeId: "compose_map",
      port: "map",
    });
  });

  it("walks a Graph whose edges close a cycle", () => {
    const companion = findCompanionMapSourceForDecisionNode({
      ...none,
      nodeId: "decide",
      nodes: [DECISION, LAYER, COMPOSE],
      edges: [
        edge("e1", "decide", "resolved", "vector_layer", "items"),
        edge("e2", "vector_layer", "layer", "compose_map", "items"),
        edge("e3", "compose_map", "map", "vector_layer", "items"),
        edge("e4", "vector_layer", "layer", "vector_layer", "items"),
      ],
    });
    expect(companion).toEqual<PaneSource>({
      kind: "output",
      nodeId: "compose_map",
      port: "map",
    });
  });
});

describe("isMapPaneSource", () => {
  const input = {
    nodes: [MAP, TABLE, COMPOSE],
    cards: [card("card-map", "Mapper"), card("card-held", "Held map")],
    cardEdges: [cardFeed("v1", "mapper", "card-map", "map")],
    artifactTypes: TYPES,
  };

  it("reads a map output as a map, and a table output as not one", () => {
    expect(
      isMapPaneSource({ kind: "output", nodeId: "mapper", port: "map" }, input),
    ).toBe(true);
    expect(
      isMapPaneSource(
        { kind: "output", nodeId: "table", port: "table" },
        input,
      ),
    ).toBe(false);
    expect(
      isMapPaneSource(
        { kind: "output", nodeId: "compose_map", port: "map" },
        input,
      ),
    ).toBe(true);
  });

  it("reads a card through the step feeding it, or through what it holds", () => {
    expect(isMapPaneSource({ kind: "card", cardId: "card-map" }, input)).toBe(
      true,
    );
    const held: ArtifactCardNode = {
      ...card("card-held", "Held map"),
      data: {
        layout: null,
        mode: null,
        title: "Held map",
        artifactRef: {
          artifact_id: "art-map",
          artifact_type: GEO_MAP_DOCUMENT_TYPE_ID,
          schema_version: 1,
        },
      },
    };
    expect(
      isMapPaneSource(
        { kind: "card", cardId: "card-held" },
        { ...input, cards: [held] },
      ),
    ).toBe(true);
    expect(isMapPaneSource({ kind: "card", cardId: "card-held" }, input)).toBe(
      false,
    );
  });

  it("says no for a source that is not an artifact at all", () => {
    expect(isMapPaneSource({ kind: "node", nodeId: "mapper" }, input)).toBe(
      false,
    );
    expect(isMapPaneSource({ kind: "card", cardId: "gone" }, input)).toBe(
      false,
    );
  });
});

describe("findDecisionNodeForTableSource", () => {
  const into = edge("e1", "table", "table", "decide", "items");

  it("finds the queue an output is wired into", () => {
    expect(
      findDecisionNodeForTableSource(
        { kind: "output", nodeId: "table", port: "table" },
        { nodes: [DECISION, TABLE], edges: [into] },
      ),
    ).toBe("decide");
  });

  it("ignores a disabled edge, another port, and a step that is not a queue", () => {
    const nodes = [DECISION, TABLE, MAP];
    expect(
      findDecisionNodeForTableSource(
        { kind: "output", nodeId: "table", port: "table" },
        {
          nodes,
          edges: [edge("e1", "table", "table", "decide", "items", false)],
        },
      ),
    ).toBeNull();
    expect(
      findDecisionNodeForTableSource(
        { kind: "output", nodeId: "table", port: "table" },
        {
          nodes,
          edges: [edge("e1", "table", "table", "decide", "reference")],
        },
      ),
    ).toBeNull();
    expect(
      findDecisionNodeForTableSource(
        { kind: "output", nodeId: "table", port: "table" },
        { nodes, edges: [edge("e1", "table", "table", "mapper", "items")] },
      ),
    ).toBeNull();
  });

  it("finds the queue whose items origin was authored from the card", () => {
    expect(
      findDecisionNodeForTableSource(
        { kind: "card", cardId: "card-table" },
        {
          nodes: [DECISION, TABLE],
          edges: [],
          origins: [
            {
              id: "origin-1",
              to_node: "decide",
              to_port: "items",
              source_card_ids: ["card-table"],
            },
          ],
        },
      ),
    ).toBe("decide");
  });

  it("falls back to the step a card is fed by", () => {
    expect(
      findDecisionNodeForTableSource(
        { kind: "card", cardId: "card-table" },
        {
          nodes: [DECISION, TABLE],
          edges: [into],
          cardEdges: [cardFeed("v1", "table", "card-table", "table")],
        },
      ),
    ).toBe("decide");
  });

  it("leaves a table nobody queues alone", () => {
    expect(
      findDecisionNodeForTableSource(
        { kind: "card", cardId: "card-table" },
        { nodes: [DECISION, TABLE], edges: [into] },
      ),
    ).toBeNull();
    expect(
      findDecisionNodeForTableSource(
        { kind: "node", nodeId: "table" },
        { nodes: [DECISION, TABLE], edges: [into] },
      ),
    ).toBeNull();
  });
});

describe("resolveStagePaneArtifactId and stageGraphArtifactIds", () => {
  const tableRef = {
    artifact_id: "table-1",
    artifact_type: "table.data",
    schema_version: 1,
  };
  const producer: WorkflowNode = {
    id: "match",
    position: { x: 0, y: 0 },
    data: {
      ...createWorkflowNodeData(
        nodeSpecFixture({
          operator_id: "table.match_places",
          outputs: [port("matches", "output", "table.data")],
        }),
      ),
      run: {
        node_id: "match",
        status: "succeeded",
        error: null,
        result_fingerprint: "fp",
        created_at: null,
        outputs: [
          {
            port: "matches",
            kind: "single",
            artifacts: [
              {
                artifact_id: "matches-1",
                artifact_type: "table.data",
                schema_version: 1,
                content_hash: null,
              },
            ],
            value: {
              artifact_id: "matches-1",
              artifact_type: "table.data",
              schema_version: 1,
            },
          },
        ],
      },
    },
  };
  const card: ArtifactCardNode = {
    id: "card-1",
    position: { x: 0, y: 0 },
    data: {
      layout: null,
      mode: null,
      title: "Register",
      artifactRef: tableRef,
    },
  };
  const graph = { nodes: [producer], cards: [card], cardEdges: [] };

  it.each([
    { kind: "card", cardId: "card-1" },
    { kind: "output", nodeId: "match", port: "matches" },
  ] as const)("keeps the ordered members of a $kind sequence", (source) => {
    const ids = ["scan-c", "scan-a", "scan-b", "scan-a"];
    const value = {
      artifact_type: "file.image",
      schema_version: 1,
      ordered: true,
      index_key: "order_index",
      item_refs: ids.map((artifact_id) => ({
        artifact_id,
        artifact_type: "file.image",
        schema_version: 1,
      })),
    };
    const run = producer.data.run;
    if (!run) throw new Error("Missing run");
    const graph = {
      nodes: [
        {
          ...producer,
          data: {
            ...producer.data,
            run: {
              ...run,
              outputs: [
                {
                  port: "matches",
                  kind: "sequence" as const,
                  value,
                  artifacts: value.item_refs.map((ref) => ({
                    ...ref,
                    content_hash: null,
                  })),
                },
              ],
            },
          },
        },
      ],
      cards: [{ ...card, data: { ...card.data, artifactRef: value } }],
      cardEdges: [],
    };

    const artifactTypes = [
      {
        key: { id: "file.image", schema_version: 1 },
        title: "Image",
        preview_kind: "image",
      },
    ] as unknown as ArtifactTypeSpec[];

    const pane = resolveStagePaneLineage(source, graph, artifactTypes);

    expect(pane).toEqual({ artifactId: "scan-c", sequenceArtifactIds: ids });
  });

  it.each(["pdf", "tiff"] as const)(
    "keeps only the first member for %s sequences",
    (previewKind) => {
      const ids = ["doc-a", "doc-b"];
      const typeId = previewKind === "pdf" ? "file.pdf" : "image.tiff";
      const value = {
        artifact_type: typeId,
        schema_version: 1,
        ordered: true,
        index_key: "order_index",
        item_refs: ids.map((artifact_id) => ({
          artifact_id,
          artifact_type: typeId,
          schema_version: 1,
        })),
      };
      const localGraph = {
        nodes: [],
        cards: [{ ...card, data: { ...card.data, artifactRef: value } }],
        cardEdges: [],
      };
      const artifactTypes = [
        {
          key: { id: typeId, schema_version: 1 },
          title: previewKind.toUpperCase(),
          preview_kind: previewKind,
        },
      ] as unknown as ArtifactTypeSpec[];

      const pane = resolveStagePaneLineage(
        { kind: "card", cardId: "card-1" },
        localGraph,
        artifactTypes,
      );

      expect(pane).toEqual({ artifactId: "doc-a" });
    },
  );

  it("reads each pane's artifact from what the Graph already holds", () => {
    expect(
      resolveStagePaneArtifactId({ kind: "card", cardId: "card-1" }, graph),
    ).toBe("table-1");
    expect(
      resolveStagePaneArtifactId(
        { kind: "output", nodeId: "match", port: "matches" },
        graph,
      ),
    ).toBe("matches-1");
    expect(
      resolveStagePaneArtifactId(
        { kind: "artifact", ref: { ...tableRef, artifact_id: "lib-1" } },
        graph,
      ),
    ).toBe("lib-1");
  });

  it("names no artifact for history, steps, queues, live tools and missing cards", () => {
    expect(
      resolveStagePaneArtifactId(
        { kind: "output", nodeId: "match", port: "matches", historyId: "h" },
        graph,
      ),
    ).toBeNull();
    expect(
      resolveStagePaneArtifactId({ kind: "node", nodeId: "match" }, graph),
    ).toBeNull();
    expect(
      resolveStagePaneArtifactId(
        { kind: "decision-queue", nodeId: "match" },
        graph,
      ),
    ).toBeNull();
    expect(
      resolveStagePaneArtifactId({ kind: "live-tool", nodeId: "match" }, graph),
    ).toBeNull();
    expect(
      resolveStagePaneArtifactId({ kind: "card", cardId: "gone" }, graph),
    ).toBeNull();
  });

  it("lists every output and card artifact once", () => {
    expect(stageGraphArtifactIds(graph)).toEqual(["matches-1", "table-1"]);
  });

  it("leads with fresh links-only pair tables and excludes their stale result", () => {
    const pairRef = {
      artifact_id: "pairs-1",
      artifact_type: "table.data",
      schema_version: 1,
      content_hash: null,
    };
    const pairSpec = nodeSpecFixture({
      operator_id: "table.join",
      outputs: [port("table", "output", "table.data")],
    });
    const pairData = createWorkflowNodeData(pairSpec);
    const pairNode: WorkflowNode = {
      id: "pairs",
      position: { x: 0, y: 0 },
      data: {
        ...pairData,
        config: { ...pairData.config, how: "links_only" },
        execution: { status: "succeeded" },
        run: {
          node_id: "pairs",
          status: "succeeded",
          error: null,
          result_fingerprint: "pairs-fp",
          created_at: null,
          outputs: [
            {
              port: "table",
              kind: "single",
              artifacts: [pairRef],
              value: pairRef,
            },
          ],
        },
      },
    };
    const withPair = { ...graph, nodes: [producer, pairNode] };

    expect(stageLineageArtifactIds(withPair.nodes, [])).toEqual(["pairs-1"]);
    expect(stageGraphArtifactIds(withPair)).toEqual([
      "pairs-1",
      "matches-1",
      "table-1",
    ]);

    const stale = {
      ...withPair,
      nodes: [
        producer,
        {
          ...pairNode,
          data: { ...pairNode.data, execution: { status: "idle" as const } },
        },
      ],
    };
    expect(stageLineageArtifactIds(stale.nodes, ["pairs-1"])).toEqual([]);
    expect(stageGraphArtifactIds(stale)).toEqual(["matches-1", "table-1"]);

    const switched = {
      ...pairNode,
      data: {
        ...pairNode.data,
        execution: { status: "idle" as const },
        config: { how: "left" },
      },
    };
    expect(stageLineageArtifactIds([switched], ["pairs-1"])).toEqual([]);
  });
});

it("lists a lookup Graph once and names the Graph of a lookup step", () => {
  const lookup = nodeSpecFixture({
    operator_id: "gis.geonames.lookup",
    title: "Lookup",
    inputs: [
      port("name", "input", "scalar.text"),
      { ...port("near", "input", "geo.point"), required: false },
    ],
    outputs: [port("places", "output", "table.data")],
  });
  // The lookup's point comes from a step that needs a table of its own.
  const two = withStep(lookupGraph("two"), "again", "rows.read");
  const graphs = [
    lookupGraph("one"),
    {
      ...two,
      edges: [
        {
          id: "point",
          from_node: "again",
          from_port: "kept",
          to_node: "two-lookup",
          to_port: "near",
          enabled: true,
          collection_mode: "direct" as const,
          conversion_path: [],
        },
      ],
    },
  ];
  const specs = [
    lookup,
    nodeSpecFixture({
      operator_id: "rows.read",
      inputs: [port("rows", "input", "table.data")],
      outputs: [port("kept", "output", "geo.point")],
    }),
  ];
  const nodes = graphSteps(graphs, specs);
  const options = stageSourceOptions({
    nodes,
    edges: [],
    cards: [],
    canvas: canvasOf(nodes, [], graphs),
    registry: {
      nodes: specs,
      areas: [],
      tasks: [],
      packs: [],
      plugins: [],
      artifact_types: [],
      artifact_conversions: [],
    },
  });
  expect(options.filter((o) => o.group === "tools")).toMatchObject([
    {
      label: "Lookup (Atlas two)",
      source: { kind: "live-tool", nodeId: "two-lookup" },
    },
    {
      label: "Atlas one",
      source: { kind: "live-tool", graphId: "one", nodeId: null },
    },
  ]);
});
