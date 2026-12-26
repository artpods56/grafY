import { describe, expect, it } from "vitest";

import type { ArtifactRef, CanvasOrigin } from "@/lib/api";

import type { WorkflowEdge } from "../../authoring/types";

import { resolveDecisionQueuePorts } from "./useDecisionQueueInputs";

function ref(id: string, type = "table.data"): ArtifactRef {
  return {
    artifact_id: id,
    artifact_type: type,
    schema_version: 1,
  };
}

function edge(
  targetPort: string,
  source = "table",
  sourcePort = "table",
  enabled = true,
): WorkflowEdge {
  return {
    id: `${source}-${targetPort}`,
    source,
    sourcePort,
    target: "decide",
    targetPort,
    data: { enabled, collectionMode: "direct", conversionPath: [] },
  };
}

function origin(id: string, toPort: string, value: ArtifactRef): CanvasOrigin {
  return {
    role: "constant",
    id,
    to_node: "decide",
    to_port: toPort,
    to_plug: null,
    value,
    source_card_ids: null,
    collection_mode: "direct",
    conversion_path: [],
  };
}

describe("resolveDecisionQueuePorts", () => {
  it("reads the edge that feeds the table", () => {
    expect(
      resolveDecisionQueuePorts({
        nodeId: "decide",
        edges: [edge("items"), edge("decisions", "authored", "table")],
        origins: [],
      }),
    ).toEqual({
      items: { kind: "edge", nodeId: "table", port: "table" },
      candidates: null,
      // An edge on `decisions` is not the authored table the queue retargets.
      decisionsOrigin: null,
    });
  });

  it("falls back to an origin when its edge is disabled or absent", () => {
    const origins = [origin("o-items", "items", ref("art-items"))];
    expect(
      resolveDecisionQueuePorts({
        nodeId: "decide",
        edges: [edge("items", "stale", "table", false)],
        origins,
      }).items,
    ).toEqual({ kind: "origin", ref: ref("art-items") });
    expect(
      resolveDecisionQueuePorts({
        nodeId: "decide",
        edges: [],
        origins,
      }).items,
    ).toEqual({ kind: "origin", ref: ref("art-items") });
  });

  it("names the decisions origin Save retargets, first artifact and all", () => {
    const ports = resolveDecisionQueuePorts({
      nodeId: "decide",
      edges: [edge("items")],
      origins: [
        origin("o-cardless", "items", ref("art-other")),
        {
          ...origin("o-decisions", "decisions", ref("art-old")),
          value: {
            ...ref("art-old"),
            artifact_type: "table.data",
            index_key: "order_index",
            ordered: false,
            metadata: {},
            item_refs: [ref("art-old"), ref("art-new")],
          },
        },
      ],
    });
    // The enabled edge outranks the origin on the same port.
    expect(ports.items).toEqual({
      kind: "edge",
      nodeId: "table",
      port: "table",
    });
    expect(ports.decisionsOrigin).toEqual({
      id: "o-decisions",
      artifactRef: ref("art-old"),
    });
  });

  it("says nothing is wired when both ports are empty", () => {
    expect(
      resolveDecisionQueuePorts({ nodeId: "decide", edges: [], origins: [] }),
    ).toEqual({ items: null, candidates: null, decisionsOrigin: null });
  });

  it("reads the related candidates from their own edge or origin", () => {
    expect(
      resolveDecisionQueuePorts({
        nodeId: "decide",
        edges: [
          edge("items", "match", "items"),
          edge("candidates", "match", "alternatives"),
        ],
        origins: [],
      }).candidates,
    ).toEqual({ kind: "edge", nodeId: "match", port: "alternatives" });
    expect(
      resolveDecisionQueuePorts({
        nodeId: "decide",
        edges: [edge("candidates", "match", "alternatives", false)],
        origins: [origin("o-candidates", "candidates", ref("art-cands"))],
      }).candidates,
    ).toEqual({ kind: "origin", ref: ref("art-cands") });
  });
});
