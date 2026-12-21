import { describe, expect, it } from "vitest";

import type { RelatedLineageArtifact } from "@/lib/api";

import type { ArtifactLineageIncoming } from "../../artifacts/artifact-interactions";
import type {
  ArtifactViewerEdge,
  ArtifactViewerNode,
} from "../../artifacts/artifact-viewer";
import type { WorkflowEdge, WorkflowNode } from "../../authoring/types";
import { createWorkflowNodeData } from "../../authoring/types";
import { artifactPortFixture, nodeSpecFixture } from "../../test-fixtures";

import {
  buildStageFlowGraph,
  buildStageFlowLayout,
  flowNodeIdForSource,
  FLOW_COL_GAP,
  FLOW_NODE_HEIGHT_COMPACT,
  FLOW_NODE_HEIGHT_TALL,
  FLOW_NODE_WIDTH,
  FLOW_PADDING,
  layoutStageFlowGraph,
  type StageFlowInput,
  type StageFlowOpenPane,
} from "./stage-flow-model";
import {
  incomingLineageBadge,
  selectionLineageBadge,
} from "./stage-lineage-labels";
import { TABLE_APPLY_DECISIONS_OPERATOR_ID } from "./stage-sources";

function step(
  id: string,
  operatorId: string,
  options: {
    readonly title?: string;
    readonly y?: number;
    readonly outputs?: Readonly<Record<string, string>>;
    readonly manyOutputs?: boolean;
    /** Output port name -> artifact id of a succeeded run. */
    readonly ran?: Readonly<Record<string, string>>;
  } = {},
): WorkflowNode {
  const spec = nodeSpecFixture({
    operator_id: operatorId,
    title: options.title ?? id,
    inputs: [
      artifactPortFixture({
        name: "in",
        direction: "input",
        artifact_type: { id: "table.data", schema_version: 1 },
      }),
    ],
    outputs: Object.entries(options.outputs ?? {}).map(([name, typeId]) =>
      artifactPortFixture({
        name,
        direction: "output",
        artifact_type: { id: typeId, schema_version: 1 },
        ...(options.manyOutputs ? { shape: "many" as const } : {}),
      }),
    ),
  });
  const data = createWorkflowNodeData(spec);
  const ran = options.ran;
  return {
    id,
    position: { x: 0, y: options.y ?? 0 },
    data: ran
      ? {
          ...data,
          run: {
            status: "succeeded",
            outputs: Object.entries(ran).map(([port, artifactId]) => ({
              port,
              artifacts: [
                {
                  artifact_id: artifactId,
                  artifact_type: "table.data",
                  schema_version: 1,
                },
              ],
            })),
          } as unknown as typeof data.run,
        }
      : data,
  };
}

function edge(source: string, target: string, enabled = true): WorkflowEdge {
  return {
    id: `${source}-${target}`,
    source,
    sourcePort: "out",
    target,
    targetPort: "in",
    data: { enabled, collectionMode: "direct", conversionPath: [] },
  };
}

function card(id: string, title: string, y = 0): ArtifactViewerNode {
  return {
    id,
    position: { x: 0, y },
    data: { layout: null, mode: null, title, artifactRef: null },
  };
}

function feed(
  nodeId: string,
  cardId: string,
  port: string,
): ArtifactViewerEdge {
  return {
    id: `${nodeId}-${cardId}`,
    source: nodeId,
    target: cardId,
    data: { sourcePortName: port },
  };
}

function input(overrides: Partial<StageFlowInput>): StageFlowInput {
  return {
    nodes: [],
    edges: [],
    origins: [],
    viewers: [],
    viewerEdges: [],
    instanceStates: {},
    artifactTypes: [],
    openPanes: [],
    activePaneId: null,
    mode: "drawer",
    showAllSteps: false,
    ...overrides,
  };
}

function pane(
  paneId: string,
  paneNumber: number,
  source: StageFlowOpenPane["source"],
): StageFlowOpenPane {
  return { paneId, paneNumber, source, artifactId: null };
}

function resolved(
  overrides: Partial<ArtifactLineageIncoming> = {},
): ArtifactLineageIncoming {
  return {
    syncMode: "follow",
    sourcePaneId: "p1",
    status: "resolved",
    relationship: "downstream",
    rowIndices: [],
    featureMatches: [],
    regionIndices: [],
    ...overrides,
  };
}

// A map Graph: OCR table → match places → to features → vector layer →
// compose, beside a raster layer that also feeds compose.
const OCR = card("ocr", "Odczyty OCR z map", 0);
const MATCH = step("match", "llm.match_places", {
  title: "Match place names",
  y: 0,
  outputs: { places: "table.data" },
  ran: { places: "art-places" },
});
const TO_FEATURES = step("to_features", "gis.to_features", {
  title: "Table to features",
  y: 0,
  outputs: { features: "geo.feature_collection" },
  ran: { features: "art-features" },
});
const VECTOR = step("vector", "gis.map.vector_layer", {
  title: "Vector layer",
  y: 0,
  outputs: { layer: "geo.map_layer" },
  ran: { layer: "art-vector-layer" },
});
const RASTER = step("raster", "gis.map.raster_layer", {
  title: "Raster layer",
  y: 200,
  outputs: { layer: "geo.map_layer" },
  ran: { layer: "art-raster-layer" },
});
const COMPOSE = step("compose", "gis.map.compose", {
  title: "Compose map",
  y: 0,
  outputs: { map: "geo.map_document" },
  ran: { map: "art-map" },
});
const MAP_GRAPH = input({
  nodes: [MATCH, TO_FEATURES, VECTOR, RASTER, COMPOSE],
  edges: [
    edge("match", "to_features"),
    edge("to_features", "vector"),
    edge("vector", "compose"),
    edge("raster", "compose"),
  ],
  origins: [{ to_node: "match", to_port: "table", source_card_ids: ["ocr"] }],
  viewers: [OCR],
});

function ids(items: readonly { readonly id: string }[]): string[] {
  return items.map((item) => item.id);
}

describe("buildStageFlowGraph: nodes", () => {
  it("draws wired cards and Stage steps, and leaves loose cards out", () => {
    const graph = buildStageFlowGraph(
      input({
        ...MAP_GRAPH,
        viewers: [OCR, card("loose", "Notes")],
        showAllSteps: true,
      }),
    );
    expect(ids(graph.nodes).sort()).toEqual([
      "card:ocr",
      "step:compose",
      "step:match",
      "step:raster",
      "step:to_features",
      "step:vector",
    ]);
    const ocr = graph.nodes.find((node) => node.id === "card:ocr");
    expect(ocr).toMatchObject({
      kind: "card",
      title: "Odczyty OCR z map",
      primarySource: { kind: "card", cardId: "ocr" },
      outputs: [],
      isPlumbing: false,
    });
    const match = graph.nodes.find((node) => node.id === "step:match");
    expect(match).toMatchObject({
      kind: "step",
      nodeId: "match",
      operatorId: "llm.match_places",
      artifactId: "art-places",
      primarySource: { kind: "output", nodeId: "match", port: "places" },
    });
  });

  it("keeps a loose card that is open in a pane", () => {
    const graph = buildStageFlowGraph(
      input({
        viewers: [card("loose", "Notes")],
        openPanes: [pane("p1", 1, { kind: "card", cardId: "loose" })],
        activePaneId: "p1",
      }),
    );
    expect(graph.nodes[0]).toMatchObject({
      id: "card:loose",
      openPaneIds: ["p1"],
      isActivePane: true,
    });
  });

  it("counts a live-tool pane as open on its step", () => {
    const graph = buildStageFlowGraph(
      input({
        nodes: [step("lookup", "gis.geonames", { title: "GeoNames lookup" })],
        openPanes: [pane("p1", 1, { kind: "live-tool", nodeId: "lookup" })],
        activePaneId: "p1",
      }),
    );
    expect(graph.nodes[0]).toMatchObject({
      id: "step:lookup",
      openPaneIds: ["p1"],
      isActivePane: true,
    });
    expect(flowNodeIdForSource({ kind: "live-tool", nodeId: "lookup" })).toBe(
      "step:lookup",
    );
  });

  it("leads a decision step with Review and opens its queue first", () => {
    const decide = step("decide", TABLE_APPLY_DECISIONS_OPERATOR_ID, {
      title: "Apply decisions",
      outputs: { resolved: "table.data", decisions: "table.data" },
    });
    const graph = buildStageFlowGraph(
      input({
        nodes: [decide],
        openPanes: [
          pane("p2", 2, { kind: "decision-queue", nodeId: "decide" }),
        ],
      }),
    );
    const node = graph.nodes[0]!;
    expect(node.primarySource).toEqual({
      kind: "decision-queue",
      nodeId: "decide",
    });
    expect(node.outputs.map((output) => output.label)).toEqual([
      "Review",
      "resolved",
      "decisions",
    ]);
    expect(node.outputs[0]).toMatchObject({
      isDecisionQueue: true,
      openPaneId: "p2",
    });
    expect(node.outputs[1]?.openPaneId).toBeNull();
  });

  it("opens a step with no artifact output on its settings", () => {
    const graph = buildStageFlowGraph(
      input({ nodes: [step("bare", "text.noop")] }),
    );
    expect(graph.nodes[0]?.primarySource).toEqual({
      kind: "node",
      nodeId: "bare",
    });
  });

  it("names what feeds a step only when its title is shared", () => {
    const left = step("left", "gis.to_features", {
      title: "Table to features",
      outputs: { features: "geo.feature_collection" },
    });
    const right = step("right", "gis.to_features", {
      title: "Table to features",
      outputs: { features: "geo.feature_collection" },
    });
    const decide = step("decide", TABLE_APPLY_DECISIONS_OPERATOR_ID, {
      title: "Apply decisions",
      outputs: { resolved: "table.data" },
    });
    const graph = buildStageFlowGraph(
      input({
        nodes: [decide, left, right],
        edges: [edge("decide", "left")],
        origins: [
          { to_node: "right", to_port: "in", source_card_ids: ["ocr"] },
        ],
        viewers: [OCR],
      }),
    );
    const subtitle = (id: string) =>
      graph.nodes.find((node) => node.id === id)?.subtitle;
    expect(subtitle("step:left")).toBe("from Apply decisions");
    expect(subtitle("step:right")).toBe("from Odczyty OCR z map");
    expect(subtitle("step:decide")).toBeNull();
  });

  it("dims nothing without a query and matches title, subtitle and ports", () => {
    const all = buildStageFlowGraph(
      input({ ...MAP_GRAPH, showAllSteps: true }),
    );
    expect(all.nodes.every((node) => node.matchesQuery)).toBe(true);
    const found = buildStageFlowGraph(
      input({ ...MAP_GRAPH, showAllSteps: true, query: "places" }),
    );
    expect(
      found.nodes.filter((node) => node.matchesQuery).map((node) => node.id),
    ).toEqual(["step:match"]);
  });
});

describe("buildStageFlowGraph: edges and plumbing", () => {
  it("joins origins, enabled step edges and card feeds, once per pair", () => {
    const graph = buildStageFlowGraph(
      input({
        nodes: [MATCH, TO_FEATURES],
        edges: [
          edge("match", "to_features"),
          { ...edge("match", "to_features"), id: "parallel" },
          edge("to_features", "match", false),
        ],
        origins: [
          { to_node: "match", to_port: "table", source_card_ids: ["ocr"] },
        ],
        viewers: [OCR, card("view", "Places")],
        viewerEdges: [feed("match", "view", "places")],
        showAllSteps: true,
      }),
    );
    expect(ids(graph.edges)).toEqual([
      "card:ocr->step:match",
      "step:match->step:to_features",
      "step:match->card:view",
    ]);
    expect(graph.edges[0]?.label).toBe("table");
  });

  it("contracts layer plumbing into one bridged edge", () => {
    const graph = buildStageFlowGraph(MAP_GRAPH);
    expect(graph.collapsedPlumbingCount).toBe(2);
    expect(ids(graph.nodes)).not.toContain("step:vector");
    expect(ids(graph.nodes)).not.toContain("step:to_features");
    // Nothing feeds the raster layer, so there is no edge to bridge it into.
    expect(ids(graph.nodes)).toContain("step:raster");
    const bridge = graph.edges.find(
      (item) => item.id === "step:match->step:compose",
    );
    expect(bridge).toMatchObject({
      bridgedCount: 2,
      viaTitles: ["Table to features", "Vector layer"],
    });
  });

  it("never collapses a terminal feature collection", () => {
    const graph = buildStageFlowGraph(
      input({
        nodes: [MATCH, TO_FEATURES],
        edges: [edge("match", "to_features")],
      }),
    );
    expect(graph.collapsedPlumbingCount).toBe(0);
    expect(ids(graph.nodes)).toContain("step:to_features");
  });

  it("keeps plumbing visible when it is open, feeds a card or matches the query", () => {
    const open = buildStageFlowGraph(
      input({
        ...MAP_GRAPH,
        openPanes: [
          pane("p1", 1, { kind: "output", nodeId: "vector", port: "layer" }),
        ],
      }),
    );
    expect(ids(open.nodes)).toContain("step:vector");
    expect(open.collapsedPlumbingCount).toBe(1);

    const fed = buildStageFlowGraph(
      input({
        ...MAP_GRAPH,
        viewers: [OCR, card("layer-card", "Layer")],
        viewerEdges: [feed("vector", "layer-card", "layer")],
      }),
    );
    expect(ids(fed.nodes)).toContain("step:vector");

    const queried = buildStageFlowGraph(
      input({ ...MAP_GRAPH, query: "vector" }),
    );
    expect(ids(queried.nodes)).toContain("step:vector");
    expect(ids(queried.nodes)).not.toContain("step:to_features");
  });

  it("treats a sequence collector as plumbing", () => {
    const collect = step("collect", "sequence.collect", {
      outputs: { items: "table.data" },
      manyOutputs: true,
    });
    const after = step("after", "table.concat", {
      outputs: { table: "table.data" },
    });
    const graph = buildStageFlowGraph(
      input({
        nodes: [MATCH, collect, after],
        edges: [edge("match", "collect"), edge("collect", "after")],
      }),
    );
    expect(graph.collapsedPlumbingCount).toBe(1);
    expect(graph.edges.map((item) => [item.id, item.bridgedCount])).toEqual([
      ["step:match->step:after", 1],
    ]);
  });

  it("shows every step and no bridges with showAllSteps", () => {
    const graph = buildStageFlowGraph(
      input({ ...MAP_GRAPH, showAllSteps: true }),
    );
    expect(graph.collapsedPlumbingCount).toBe(0);
    expect(
      graph.nodes.filter((node) => node.isPlumbing).map((node) => node.id),
    ).toEqual(["step:to_features", "step:vector"]);
    expect(graph.edges.every((item) => item.bridgedCount === 0)).toBe(true);
  });
});

describe("buildStageFlowGraph: chooser lineage", () => {
  const related = (
    artifactId: string,
    relationship: RelatedLineageArtifact["relationship"],
    hasRecordLineage: boolean,
  ): RelatedLineageArtifact => ({
    artifact_id: artifactId,
    artifact_type: "table.data",
    has_record_lineage: hasRecordLineage,
    hops: 1,
    relationship,
  });

  it("marks the origin, linked and related nodes and lights their paths", () => {
    const graph = buildStageFlowGraph(
      input({
        ...MAP_GRAPH,
        mode: "chooser",
        showAllSteps: true,
        originSource: { kind: "output", nodeId: "match", port: "places" },
        originArtifactId: "art-places",
        relatedArtifacts: [
          related("art-map", "downstream", true),
          related("art-raster-layer", "sibling", false),
        ],
      }),
    );
    const node = (id: string) => graph.nodes.find((item) => item.id === id)!;
    expect(node("step:match")).toMatchObject({
      isOrigin: true,
      lineageStatus: "source",
    });
    expect(node("step:compose")).toMatchObject({
      lineageStatus: "linked",
      relationLabel: "Linked · Downstream",
    });
    // Related by artifact only, and with no shared ancestor no path lights.
    expect(node("step:raster")).toMatchObject({
      lineageStatus: "related",
      relationLabel: "Related",
    });
    const state = (id: string) =>
      graph.edges.find((item) => item.id === id)?.lineageState;
    expect(state("step:match->step:to_features")).toBe("linked");
    expect(state("step:vector->step:compose")).toBe("linked");
    expect(state("step:raster->step:compose")).toBe("muted");
    expect(state("card:ocr->step:match")).toBe("muted");
  });

  it("walks sibling paths through the nearest shared ancestor", () => {
    const left = step("left", "table.filter", {
      outputs: { table: "table.data" },
      ran: { table: "art-left" },
    });
    const right = step("right", "table.filter", {
      outputs: { table: "table.data" },
      ran: { table: "art-right" },
    });
    const graph = buildStageFlowGraph(
      input({
        nodes: [MATCH, left, right],
        edges: [edge("match", "left"), edge("match", "right")],
        mode: "chooser",
        originSource: { kind: "output", nodeId: "left", port: "table" },
        relatedArtifacts: [related("art-right", "sibling", false)],
      }),
    );
    const state = (id: string) =>
      graph.edges.find((item) => item.id === id)?.lineageState;
    expect(
      graph.nodes.find((item) => item.id === "step:right")?.lineageStatus,
    ).toBe("related");
    expect(state("step:match->step:left")).toBe("related");
    expect(state("step:match->step:right")).toBe("related");
  });

  it("projects a lit chain onto its bridged edge", () => {
    const graph = buildStageFlowGraph(
      input({
        ...MAP_GRAPH,
        mode: "chooser",
        originSource: { kind: "output", nodeId: "match", port: "places" },
        relatedArtifacts: [related("art-map", "downstream", true)],
      }),
    );
    expect(
      graph.edges.find((item) => item.id === "step:match->step:compose"),
    ).toMatchObject({ bridgedCount: 2, lineageState: "linked" });
  });
});

describe("buildStageFlowGraph: drawer lineage", () => {
  const panes = [
    pane("p1", 1, { kind: "output", nodeId: "match", port: "places" }),
    pane("p2", 2, { kind: "output", nodeId: "compose", port: "map" }),
  ];

  it("counts matched members even when the representative has no match", () => {
    const images = pane("p2", 2, {
      kind: "output",
      nodeId: "compose",
      port: "map",
    });
    const selection = input({
      ...MAP_GRAPH,
      showAllSteps: true,
      openPanes: [
        pane("p1", 1, { kind: "output", nodeId: "match", port: "places" }),
        { ...images, artifactId: "a", sequenceArtifactIds: ["a", "b", "c"] },
      ],
      activeSourcePaneId: "p1",
      activeSelection: {
        artifactId: "art-places",
        items: [{ kind: "row", index: 3 }],
      },
      resolvedByArtifactId: {
        a: resolved({ status: "no_match" }),
        b: resolved({
          pageMatches: [{ kind: "page", artifactId: "b", index: 0 }],
        }),
        c: resolved({
          pageMatches: [{ kind: "item", artifactId: "c", index: 0 }],
        }),
      },
    });

    const graph = buildStageFlowGraph(selection);

    expect(
      graph.nodes.find((node) => node.id === "step:compose"),
    ).toMatchObject({
      lineageStatus: "linked",
      lineageBadge: "2 items",
    });
  });

  it("marks the selection's source and every resolved pane with counts", () => {
    const graph = buildStageFlowGraph(
      input({
        ...MAP_GRAPH,
        showAllSteps: true,
        openPanes: panes,
        activePaneId: "p1",
        activeSourcePaneId: "p1",
        activeSelection: {
          artifactId: "art-places",
          items: [{ kind: "row", index: 3 }],
        },
        resolvedByArtifactId: {
          "art-map": resolved({
            featureMatches: [
              {
                artifactId: "art-features",
                layerId: "art-vector-layer",
                featureIndex: 0,
                roles: [],
              },
              {
                artifactId: "art-features",
                layerId: "art-vector-layer",
                featureIndex: 1,
                roles: [],
              },
            ],
          }),
        },
      }),
    );
    const node = (id: string) => graph.nodes.find((item) => item.id === id)!;
    expect(node("step:match")).toMatchObject({
      isLineageSource: true,
      lineageStatus: "source",
      lineageBadge: "1 row",
    });
    expect(node("step:compose")).toMatchObject({
      lineageStatus: "linked",
      lineageBadge: "2 features",
      openPaneIds: ["p2"],
    });
    const state = (id: string) =>
      graph.edges.find((item) => item.id === id)?.lineageState;
    expect(state("step:match->step:to_features")).toBe("active");
    expect(state("step:to_features->step:vector")).toBe("active");
    expect(state("step:vector->step:compose")).toBe("active");
    // Upstream of the source and the raster branch are connected, not lit.
    expect(state("card:ocr->step:match")).toBe("related");
    expect(state("step:raster->step:compose")).toBe("muted");
  });

  it("lights the sibling branch whose layer holds a match", () => {
    const graph = buildStageFlowGraph(
      input({
        ...MAP_GRAPH,
        origins: [
          ...MAP_GRAPH.origins,
          { to_node: "raster", to_port: "in", source_card_ids: ["ocr"] },
        ],
        showAllSteps: true,
        openPanes: panes,
        activeSourcePaneId: "p1",
        activeSelection: {
          artifactId: "art-places",
          items: [{ kind: "row", index: 0 }],
        },
        resolvedByArtifactId: {
          "art-map": resolved({
            featureMatches: [
              {
                artifactId: "art-raster-layer",
                layerId: "art-raster-layer",
                featureIndex: 0,
                roles: [],
              },
            ],
          }),
        },
      }),
    );
    const state = (id: string) =>
      graph.edges.find((item) => item.id === id)?.lineageState;
    // Both branches from the shared card down to the composed map light up.
    expect(state("card:ocr->step:match")).toBe("active");
    expect(state("card:ocr->step:raster")).toBe("active");
    expect(state("step:raster->step:compose")).toBe("active");
    expect(state("step:vector->step:compose")).toBe("active");
  });

  it("without a selection relates everything reachable from the active pane", () => {
    const graph = buildStageFlowGraph(
      input({
        ...MAP_GRAPH,
        showAllSteps: true,
        openPanes: panes,
        activePaneId: "p1",
      }),
    );
    const state = (id: string) =>
      graph.edges.find((item) => item.id === id)?.lineageState;
    expect(state("card:ocr->step:match")).toBe("related");
    expect(state("step:vector->step:compose")).toBe("related");
    expect(state("step:raster->step:compose")).toBe("muted");
    expect(graph.nodes.every((node) => node.lineageStatus === "neutral")).toBe(
      true,
    );
  });

  it("never collapses the lineage source", () => {
    const graph = buildStageFlowGraph(
      input({
        ...MAP_GRAPH,
        openPanes: [],
        activeSourcePaneId: "gone",
        activeSelection: {
          artifactId: "art-vector-layer",
          items: [{ kind: "feature", index: 0 }],
        },
      }),
    );
    expect(ids(graph.nodes)).toContain("step:vector");
  });

  it("lights an open decision-queue step when a map click resolves to its items artifact", () => {
    const decide = step("decide", TABLE_APPLY_DECISIONS_OPERATOR_ID, {
      outputs: { resolved: "table.data", decisions: "table.data" },
      ran: { resolved: "art-resolved", decisions: "art-decisions" },
    });
    const graph = buildStageFlowGraph(
      input({
        nodes: [MATCH, decide, TO_FEATURES, VECTOR, COMPOSE],
        edges: [
          edge("match", "decide"),
          edge("decide", "to_features"),
          edge("to_features", "vector"),
          edge("vector", "compose"),
        ],
        origins: MAP_GRAPH.origins,
        viewers: MAP_GRAPH.viewers,
        openPanes: [
          {
            paneId: "p-review",
            paneNumber: 1,
            source: { kind: "decision-queue", nodeId: "decide" },
            artifactId: "art-places",
          },
          {
            paneId: "p-map",
            paneNumber: 2,
            source: { kind: "output", nodeId: "compose", port: "map" },
            artifactId: "art-map",
          },
        ],
        activeSourcePaneId: "p-map",
        activeSelection: {
          artifactId: "art-map",
          items: [{ kind: "feature", index: 0 }],
        },
        resolvedByArtifactId: {
          "art-places": resolved({ rowIndices: [0] }),
        },
      }),
    );
    const decideNode = graph.nodes.find((item) => item.id === "step:decide")!;
    expect(decideNode).toMatchObject({
      lineageStatus: "linked",
      lineageBadge: "1 row",
      openPaneIds: ["p-review"],
    });
    const bridged = graph.edges.find(
      (item) => item.fromId === "step:decide" && item.toId === "step:compose",
    );
    expect(bridged?.lineageState).toBe("active");
  });
});

describe("lineage badges", () => {
  it("counts rows, features, regions, or says Linked", () => {
    expect(incomingLineageBadge(resolved({ rowIndices: [1, 2] }))).toBe(
      "2 rows",
    );
    expect(incomingLineageBadge(resolved({ regionIndices: [4] }))).toBe(
      "1 region",
    );
    expect(incomingLineageBadge(resolved())).toBe("Linked");
  });

  it("names a mixed selection items", () => {
    expect(
      selectionLineageBadge({
        artifactId: "a",
        items: [{ kind: "feature" }, { kind: "feature" }],
      }),
    ).toBe("2 features");
    expect(
      selectionLineageBadge({
        artifactId: "a",
        items: [{ kind: "row" }, { kind: "feature" }, { kind: "item" }],
      }),
    ).toBe("3 items");
  });
});

describe("layoutStageFlowGraph", () => {
  it("ranks by longest path and pulls a card beside the step it feeds", () => {
    const layout = buildStageFlowLayout(
      input({ ...MAP_GRAPH, showAllSteps: true }),
    );
    const rank = Object.fromEntries(
      layout.nodes.map((node) => [node.id, node.rank]),
    );
    expect(rank).toEqual({
      "card:ocr": 0,
      "step:match": 1,
      "step:to_features": 2,
      "step:vector": 3,
      // A pure source is pulled to just left of its consumer.
      "step:raster": 3,
      "step:compose": 4,
    });
    expect(layout.width).toBe(
      FLOW_PADDING * 2 + 5 * FLOW_NODE_WIDTH + 4 * FLOW_COL_GAP,
    );
    const ocr = layout.nodes.find((node) => node.id === "card:ocr")!;
    expect(ocr.x).toBe(FLOW_PADDING);
    expect(ocr.height).toBe(FLOW_NODE_HEIGHT_COMPACT);
  });

  it("orders a column by its predecessors, then by canvas y", () => {
    const a = step("a", "t.a", { y: 300, outputs: { o: "table.data" } });
    const b = step("b", "t.b", { y: 0, outputs: { o: "table.data" } });
    const a2 = step("a2", "t.c", { y: 0, outputs: { o: "table.data" } });
    const b2 = step("b2", "t.d", { y: 300, outputs: { o: "table.data" } });
    const layout = buildStageFlowLayout(
      input({
        nodes: [a, b, a2, b2],
        edges: [edge("a", "a2"), edge("b", "b2")],
      }),
    );
    const column = (rank: number) =>
      layout.nodes.filter((node) => node.rank === rank).map((node) => node.id);
    expect(column(0)).toEqual(["step:b", "step:a"]);
    // b2 follows b (row 0) even though a2 sits higher on the canvas.
    expect(column(1)).toEqual(["step:b2", "step:a2"]);
  });

  it("survives a cycle", () => {
    const a = step("a", "t.a", { outputs: { o: "table.data" } });
    const b = step("b", "t.b", { outputs: { o: "table.data" } });
    const layout = buildStageFlowLayout(
      input({ nodes: [a, b], edges: [edge("a", "b"), edge("b", "a")] }),
    );
    expect(layout.nodes.map((node) => node.rank).sort()).toEqual([0, 1]);
    expect(layout.edges).toHaveLength(2);
  });

  it("draws a Bézier from right-centre to left-centre", () => {
    const layout = buildStageFlowLayout(
      input({
        nodes: [MATCH, TO_FEATURES],
        edges: [edge("match", "to_features")],
      }),
    );
    const [only] = layout.edges;
    const x1 = FLOW_PADDING + FLOW_NODE_WIDTH;
    const x2 = FLOW_PADDING + FLOW_NODE_WIDTH + FLOW_COL_GAP;
    const y = FLOW_PADDING + FLOW_NODE_HEIGHT_COMPACT / 2;
    expect(only?.path).toBe(
      `M ${x1} ${y} C ${x1 + 24} ${y}, ${x2 - 24} ${y}, ${x2} ${y}`,
    );
  });

  it("makes a node tall for a subtitle or several ports, and centres columns", () => {
    const decide = step("decide", TABLE_APPLY_DECISIONS_OPERATOR_ID, {
      outputs: { resolved: "table.data" },
    });
    const layout = layoutStageFlowGraph(
      buildStageFlowGraph(
        input({
          nodes: [decide, MATCH, TO_FEATURES],
          edges: [edge("decide", "to_features"), edge("match", "to_features")],
        }),
      ),
    );
    const node = (id: string) => layout.nodes.find((item) => item.id === id)!;
    expect(node("step:decide").height).toBe(FLOW_NODE_HEIGHT_TALL);
    expect(node("step:match").height).toBe(FLOW_NODE_HEIGHT_COMPACT);
    const columnHeight = FLOW_NODE_HEIGHT_TALL + FLOW_NODE_HEIGHT_COMPACT + 12;
    expect(layout.height).toBe(FLOW_PADDING * 2 + columnHeight);
    expect(node("step:to_features").y).toBe(
      FLOW_PADDING + (columnHeight - FLOW_NODE_HEIGHT_COMPACT) / 2,
    );
  });

  it("lays out nothing as an empty padded box", () => {
    const layout = buildStageFlowLayout(input({}));
    expect(layout).toMatchObject({
      nodes: [],
      edges: [],
      width: FLOW_PADDING * 2,
      height: FLOW_PADDING * 2,
    });
  });
});

it("never marks a local step for a sibling live-tool target", () => {
  expect(flowNodeIdForSource({ kind: "live-tool", nodeId: "lookup" })).toBe(
    "step:lookup",
  );
  expect(
    flowNodeIdForSource({
      kind: "live-tool",
      graphId: "atlas",
      nodeId: "lookup",
    }),
  ).toBeNull();
  expect(
    flowNodeIdForSource({ kind: "live-tool", graphId: "atlas" }),
  ).toBeNull();
});
