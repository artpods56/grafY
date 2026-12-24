import { describe, expect, it } from "vitest";

import type {
  ArtifactRef,
  NodeRegistry,
  NodeSpec,
  Port,
  RunNodeResult,
} from "@/lib/api";

import {
  cardArtifactRefs,
  type ArtifactCardValue,
} from "../../artifacts/artifact-card";
import {
  ARTIFACT_ORIGIN_EDGE_TYPE,
  type ArtifactOriginEdge,
} from "../../artifacts/artifact-origin-edge";
import {
  ARTIFACT_VIEWER_EDGE_TYPE,
  ARTIFACT_VIEWER_INPUT_HANDLE,
  ARTIFACT_VIEWER_NODE_TYPE,
  artifactViewersFromPresentation,
  type ArtifactViewerCanvasState,
  type ArtifactViewerEdge,
  type ArtifactViewerNode,
  type GraphPresentation,
} from "../../artifacts/artifact-viewer";
import { withViewerArtifactRef } from "../../artifacts/artifact-viewer-edits";
import { hydrateAuthoredGraphDocument } from "../../authoring/saved-graph";
import { createAnnotationNode } from "../../authoring/annotations";
import {
  applyGraphCommandNormalized,
  type AuthoredGraphDocument,
  type AuthoredGraphNode,
} from "../../authoring/graph-document";
import {
  deleteNoticeFor,
  headAfterDelete,
  sameValue,
  snapshotDelete,
  undoBatch,
  type CanvasHead,
} from "./delete-undo";

const step = (id: string, x: number): AuthoredGraphNode => ({
  id,
  kind: "builtin",
  operator_id: "text.split",
  operator_version: 1,
  position: { x, y: 0 },
  layout: null,
  config: { separator: "," },
  input_plugs: [],
  artifact_type_bindings: [],
});

const document: AuthoredGraphDocument = {
  name: "Test",
  nodes: [step("a", 0), step("b", 400), step("c", 800)],
  edges: [
    {
      id: "a-b",
      from_node: "a",
      from_port: "result",
      to_node: "b",
      to_port: "text",
      to_plug: null,
      collection_mode: "direct",
      enabled: true,
      conversion_path: [],
    },
    {
      id: "b-c",
      from_node: "b",
      from_port: "result",
      to_node: "c",
      to_port: "text",
      to_plug: null,
      collection_mode: "direct",
      enabled: true,
      conversion_path: [],
    },
  ],
  origins: [],
  agents: [],
};

const presentation: GraphPresentation = {
  views: [],
  viewers: [
    {
      id: "card",
      position: { x: 0, y: 300 },
      artifact_ref: null,
      mode: "artifact",
    },
  ],
  links: [
    {
      id: "link",
      source_node_id: "b",
      source_port_name: "result",
      target_viewer_id: "card",
    },
  ],
  annotations: [
    {
      id: "note",
      kind: "text",
      position: { x: 0, y: 500 },
      layout: { width: 150, height: 100 },
      text: "Note",
      title: "",
      color: "#475569",
      member_ids: [],
    },
  ],
  bindings: [],
};

const head: CanvasHead = {
  document,
  presentation: artifactViewersFromPresentation(presentation),
};

function applyAll(
  doc: AuthoredGraphDocument,
  commands: readonly Parameters<typeof applyGraphCommandNormalized>[1][],
): AuthoredGraphDocument {
  return commands.reduce(applyGraphCommandNormalized, doc);
}

describe("delete undo", () => {
  it("restores membership while keeping concurrent graph edits and assignments", () => {
    const frame = createAnnotationNode(
      "section",
      { x: 0, y: 0 },
      "annotation-ocr",
    );
    frame.data.memberIds = ["a", "b"];
    const grouped = {
      document,
      presentation: { ...head.presentation, annotations: [frame] },
    };
    const after = headAfterDelete(grouped, ["a"], []);
    const snapshot = snapshotDelete(grouped, after)!;
    const current = {
      ...frame,
      data: { ...frame.data, title: "OCR", memberIds: ["b", "c"] },
    };
    const latest = {
      ...after,
      presentation: { ...after.presentation, annotations: [current] },
    };
    const undo = undoBatch(snapshot, latest);
    expect(undo?.presentation?.annotations[0]?.data).toMatchObject({
      title: "OCR",
      memberIds: ["b", "c", "a"],
    });

    const removed = headAfterDelete(grouped, [frame.id], []);
    const other = createAnnotationNode(
      "section",
      { x: 400, y: 0 },
      "annotation-other",
    );
    other.data.memberIds = ["a"];
    const moved = {
      ...removed,
      presentation: { ...removed.presentation, annotations: [other] },
    };
    const revived = undoBatch(snapshotDelete(grouped, removed)!, moved);
    expect(
      revived?.presentation?.annotations.map((a) => a.data.memberIds),
    ).toEqual([["a"], ["b"]]);
  });

  it("brings two wired cards and the pipe between them back with the same ids", () => {
    const after = headAfterDelete(head, ["a", "b"], []);
    expect(after.document.nodes.map((node) => node.id)).toEqual(["c"]);
    const snapshot = snapshotDelete(head, after);
    expect(snapshot?.cardCount).toBe(2);
    expect(snapshot?.edges.map((edge) => edge.id).sort()).toEqual([
      "a-b",
      "b-c",
    ]);
    // The output card followed b, so its link went with it.
    expect(snapshot?.viewerEdges.map((edge) => edge.id)).toEqual(["link"]);

    const batch = undoBatch(snapshot!, after);
    expect(batch).not.toBeNull();
    const restored = applyAll(after.document, batch!.commands);
    expect(restored.nodes.map((node) => node.id).sort()).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(restored.edges.map((edge) => edge.id).sort()).toEqual([
      "a-b",
      "b-c",
    ]);
    expect(batch!.presentation?.edges.map((edge) => edge.id)).toEqual(["link"]);
    expect(batch!.restored.nodeIds).toEqual(["a", "b"]);
  });

  it("refuses once a peer edits a neighbour", () => {
    const after = headAfterDelete(head, ["a", "b"], []);
    const snapshot = snapshotDelete(head, after)!;
    const edited: CanvasHead = {
      ...after,
      document: applyGraphCommandNormalized(after.document, {
        kind: "update_node_configuration",
        node_id: "c",
        field: "separator",
        value: ";",
      }),
    };
    expect(undoBatch(snapshot, edited)).toBeNull();
  });

  it("still undoes after a peer only moves a neighbour", () => {
    const after = headAfterDelete(head, ["a", "b"], []);
    const snapshot = snapshotDelete(head, after)!;
    const moved: CanvasHead = {
      ...after,
      document: applyGraphCommandNormalized(after.document, {
        kind: "move_nodes",
        positions: [{ node_id: "c", x: 900, y: 40 }],
      }),
    };
    expect(undoBatch(snapshot, moved)).not.toBeNull();
  });

  it("refuses when a removed id is in use again", () => {
    const after = headAfterDelete(head, ["a"], []);
    const snapshot = snapshotDelete(head, after)!;
    const reused: CanvasHead = {
      ...after,
      document: applyGraphCommandNormalized(after.document, {
        kind: "add_node",
        node: step("a", 10),
      }),
    };
    expect(undoBatch(snapshot, reused)).toBeNull();
  });

  it("puts back a note and a lone pipe", () => {
    const after = headAfterDelete(head, ["note"], ["b-c"]);
    const snapshot = snapshotDelete(head, after)!;
    expect(snapshot.cardCount).toBe(1);
    expect(snapshot.pipeCount).toBe(1);
    const batch = undoBatch(snapshot, after)!;
    expect(batch.presentation?.annotations.map((node) => node.id)).toEqual([
      "note",
    ]);
    expect(applyAll(after.document, batch.commands).edges).toHaveLength(2);
  });

  it("returns no snapshot when nothing was removed", () => {
    expect(snapshotDelete(head, headAfterDelete(head, ["missing"], []))).toBe(
      null,
    );
  });

  it("compares values regardless of key order", () => {
    expect(
      sameValue({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 }),
    ).toBe(true);
    expect(sameValue({ a: 1 }, { a: 2 })).toBe(false);
  });
});

/**
 * Unlinking an output preview: the wire goes, and the card either keeps what it
 * showed, goes with the wire when it had nothing, or stays for the wiring below
 * it. Every one of those has to Undo back to the live link.
 */
describe("undoing an unlink", () => {
  const type = { id: "file.png", schema_version: 1 };
  const output: Port = {
    name: "result",
    title: "Result",
    kind: "artifact",
    direction: "output",
    artifact_type: type,
    accepted_shapes: ["one"],
    shape: "one",
    required: true,
    variadic: false,
    instance_plugs: false,
  };
  const spec: NodeSpec = {
    pack_slugs: [],
    task_slugs: [],
    role: "operator",
    operator_id: "text.split",
    operator_version: 1,
    title: "Split",
    description: "",
    plugin_slug: "test",
    origin: "builtin",
    runnable: true,
    catalog_visible: true,
    input_schema: {},
    output_schema: {},
    config_schema: {},
    inputs: [],
    outputs: [output],
  };
  const registry: NodeRegistry = {
    areas: [],
    tasks: [],
    packs: [],
    nodes: [spec],
    artifact_types: [],
    artifact_conversions: [],
    plugins: [],
  };
  const authored: AuthoredGraphDocument = {
    name: "Preview",
    nodes: [step("b", 0)],
    edges: [],
    origins: [],
    agents: [],
  };
  const picture: ArtifactRef = {
    artifact_id: "pic",
    artifact_type: type.id,
    schema_version: type.schema_version,
  };
  const picture2: ArtifactRef = { ...picture, artifact_id: "pic-2" };
  const single: ArtifactCardValue = { ...picture };
  const sequence: ArtifactCardValue = {
    artifact_type: type.id,
    schema_version: type.schema_version,
    item_refs: [picture, picture2],
    ordered: true,
    index_key: "order_index",
  };

  /** The producer as the canvas holds it, with or without a result to show. */
  const producers = (value: ArtifactCardValue | null = single) => {
    const run: RunNodeResult | null = value
      ? {
          node_id: "b",
          status: "succeeded",
          error: null,
          outputs: [
            {
              port: "result",
              kind: "item_refs" in value ? "sequence" : "single",
              artifacts: cardArtifactRefs(value).map((ref) => ({
                ...ref,
                content_hash: null,
              })),
              value,
            },
          ],
          result_fingerprint: "fp",
          created_at: null,
        }
      : null;
    return hydrateAuthoredGraphDocument(authored, registry, run ? [run] : [])
      .nodes;
  };

  const feed: ArtifactViewerEdge = {
    id: "link",
    type: ARTIFACT_VIEWER_EDGE_TYPE,
    source: "b",
    target: "card",
    targetHandle: ARTIFACT_VIEWER_INPUT_HANDLE,
    data: { sourcePortName: "result" },
  };

  const previewHead = (
    data: Partial<ArtifactViewerNode["data"]> = {},
  ): CanvasHead => ({
    document: authored,
    presentation: {
      views: [],
      nodes: [
        {
          id: "card",
          type: ARTIFACT_VIEWER_NODE_TYPE,
          position: { x: 0, y: 300 },
          data: { layout: null, mode: "artifact", title: "Scan", ...data },
        },
      ],
      edges: [feed],
      bindings: [],
      annotations: [],
    } satisfies ArtifactViewerCanvasState,
  });

  const originEdge: ArtifactOriginEdge = {
    id: "artifact-origin:origin-1:card",
    type: ARTIFACT_ORIGIN_EDGE_TYPE,
    source: "card",
    target: "b",
    targetPort: "text",
    data: { originId: "origin-1" },
  };

  const unlink = (
    head: CanvasHead,
    nodes: ReturnType<typeof producers>,
    originEdges: readonly ArtifactOriginEdge[] = [],
  ) => headAfterDelete(head, [], ["link"], originEdges, nodes);

  it("freezes what the card showed and keeps the card itself", () => {
    const head = previewHead();
    const after = unlink(head, producers(single));
    expect(after.presentation.edges).toEqual([]);
    expect(after.presentation.nodes).toHaveLength(1);
    expect(after.presentation.nodes[0]?.data.artifactRef).toEqual(single);
    // The card is the same card: named, sized and placed as it was.
    expect(after.presentation.nodes[0]?.data.title).toBe("Scan");
    expect(after.presentation.nodes[0]?.position).toEqual({ x: 0, y: 300 });

    const snapshot = snapshotDelete(head, after);
    expect(snapshot).not.toBeNull();
    expect(snapshot?.cardCount).toBe(0);
    expect(snapshot?.viewers).toEqual([]);
    expect(snapshot?.changedViewers.map(({ after }) => after.id)).toEqual([
      "card",
    ]);

    const batch = undoBatch(snapshot!, after);
    expect(batch).not.toBeNull();
    expect(batch!.presentation?.edges.map((edge) => edge.id)).toEqual(["link"]);
    // The live link is back, so the frozen copy is no longer the card's own.
    expect(batch!.presentation?.nodes[0]?.data.artifactRef).toBeUndefined();
    expect(batch!.presentation?.nodes[0]?.data.title).toBe("Scan");
  });

  it("freezes a whole sequence and gives the link back on undo", () => {
    const head = previewHead();
    const after = unlink(head, producers(sequence));
    expect(after.presentation.nodes[0]?.data.artifactRef).toEqual(sequence);
    const snapshot = snapshotDelete(head, after)!;
    const batch = undoBatch(snapshot, after)!;
    expect(batch.presentation?.nodes[0]?.data.artifactRef).toBeUndefined();
    expect(batch.presentation?.edges.map((edge) => edge.id)).toEqual(["link"]);
  });

  it("removes an empty preview with its feed and puts both back on undo", () => {
    const head = previewHead();
    const after = unlink(head, producers(null));
    expect(after.presentation.nodes).toEqual([]);
    expect(after.presentation.edges).toEqual([]);

    const snapshot = snapshotDelete(head, after)!;
    expect(snapshot.viewers.map((node) => node.id)).toEqual(["card"]);
    expect(snapshot.viewerEdges.map((edge) => edge.id)).toEqual(["link"]);
    expect(snapshot.changedViewers).toEqual([]);

    const batch = undoBatch(snapshot, after)!;
    expect(batch.restored.viewerIds).toEqual(["card"]);
    expect(batch.presentation?.nodes.map((node) => node.id)).toEqual(["card"]);
    expect(batch.presentation?.nodes[0]?.data.artifactRef).toBeUndefined();
    expect(batch.presentation?.edges.map((edge) => edge.id)).toEqual(["link"]);
  });

  it("keeps an empty preview a step still reads from", () => {
    const head = previewHead();
    const after = unlink(head, producers(null), [originEdge]);
    expect(after.presentation.nodes).toHaveLength(1);
    expect(after.presentation.edges).toEqual([]);

    const snapshot = snapshotDelete(head, after)!;
    expect(snapshot.viewers).toEqual([]);
    expect(snapshot.changedViewers).toEqual([]);
    expect(snapshot.viewerEdges.map((edge) => edge.id)).toEqual(["link"]);

    const batch = undoBatch(snapshot, after)!;
    expect(batch.presentation?.nodes.map((node) => node.id)).toEqual(["card"]);
    expect(batch.presentation?.edges.map((edge) => edge.id)).toEqual(["link"]);
  });

  it("keeps an empty preview an input still names it in", () => {
    const head: CanvasHead = {
      ...previewHead(),
      document: {
        ...authored,
        origins: [
          {
            id: "origin-1",
            to_node: "b",
            to_port: "text",
            to_plug: null,
            collection_mode: "direct",
            value: single,
            source_card_ids: ["card"],
            conversion_path: [],
          },
        ],
      },
    };
    const after = unlink(head, producers(null));
    expect(after.presentation.nodes.map((node) => node.id)).toEqual(["card"]);
    expect(after.document.origins).toHaveLength(1);
    const snapshot = snapshotDelete(head, after)!;
    expect(snapshot.viewers).toEqual([]);
    expect(undoBatch(snapshot, after)).not.toBeNull();
  });

  it("refuses once a peer edits what the unlink froze onto the card", () => {
    const head = previewHead();
    const after = unlink(head, producers(single));
    const snapshot = snapshotDelete(head, after)!;
    const edited: CanvasHead = {
      ...after,
      presentation: withViewerArtifactRef(after.presentation, "card", sequence),
    };
    expect(undoBatch(snapshot, edited)).toBeNull();

    const retitled: CanvasHead = {
      ...after,
      presentation: {
        ...after.presentation,
        nodes: after.presentation.nodes.map((node) => ({
          ...node,
          data: { ...node.data, title: "Someone else named it" },
        })),
      },
    };
    expect(undoBatch(snapshot, retitled)).toBeNull();

    // A card removed after the unlink is not there to be handed back either.
    const removed: CanvasHead = {
      ...after,
      presentation: { ...after.presentation, nodes: [] },
    };
    expect(undoBatch(snapshot, removed)).toBeNull();
  });

  it("still undoes when a peer only moves the card the unlink froze", () => {
    const head = previewHead();
    const after = unlink(head, producers(single));
    const snapshot = snapshotDelete(head, after)!;
    const moved: CanvasHead = {
      ...after,
      presentation: {
        ...after.presentation,
        nodes: after.presentation.nodes.map((node) => ({
          ...node,
          position: { x: 640, y: 80 },
        })),
      },
    };
    const batch = undoBatch(snapshot, moved);
    expect(batch).not.toBeNull();
    // The card keeps the place it was moved to.
    expect(batch!.presentation?.nodes[0]?.position).toEqual({ x: 640, y: 80 });
    expect(batch!.presentation?.nodes[0]?.data.artifactRef).toBeUndefined();
  });

  it("names an unlink, an empty preview and an ordinary delete apart", () => {
    const head = previewHead();
    expect(
      deleteNoticeFor(
        snapshotDelete(head, unlink(head, producers(single)))!,
        [],
      ),
    ).toEqual({ kind: "notice.unlinkedSnapshot", count: 1 });
    expect(
      deleteNoticeFor(snapshotDelete(head, unlink(head, producers(null)))!, []),
    ).toEqual({ kind: "notice.removedEmptyPreview", count: 1 });
    // The card kept for a step below it is only a lost connection.
    expect(
      deleteNoticeFor(
        snapshotDelete(head, unlink(head, producers(null), [originEdge]))!,
        [],
      ),
    ).toEqual({ kind: "notice.deletedPipes", count: 1 });
    // Deleting the producer itself is still a deletion. Its preview stays on
    // the canvas without a feed, which is what it always did.
    expect(
      deleteNoticeFor(snapshotDelete(head, headAfterDelete(head, ["b"], []))!, [
        "b",
      ]),
    ).toEqual({ kind: "notice.deleted", count: 1 });
  });

  it("leaves an ordinary delete of a step and its card alone", () => {
    const head = previewHead();
    const after = headAfterDelete(head, ["b"], []);
    const snapshot = snapshotDelete(head, after)!;
    expect(snapshot.changedViewers).toEqual([]);
    expect(after.presentation.edges).toEqual([]);
  });

  it("refuses to restore a removed origin onto an input that was refilled", () => {
    const originA = {
      id: "origin-a",
      to_node: "c",
      to_port: "in",
      to_plug: null,
      value: {
        artifact_id: "art-a",
        artifact_type: "json.schema",
        schema_version: 1,
        content_hash: null,
      },
      collection_mode: "direct" as const,
      conversion_path: [],
      source_card_ids: ["card-a"],
    };
    const beforeHead: CanvasHead = {
      document: {
        ...head.document,
        edges: [],
        origins: [originA],
      },
      presentation: {
        ...head.presentation,
        nodes: [
          {
            id: "card-a",
            type: ARTIFACT_VIEWER_NODE_TYPE,
            position: { x: 0, y: 0 },
            data: {
              title: "Format A",
              artifactRef: originA.value,
              layout: null,
              mode: "artifact",
            },
          },
        ],
      },
    };
    const afterDelete: CanvasHead = {
      document: { ...beforeHead.document, origins: [] },
      presentation: { ...beforeHead.presentation, nodes: [] },
    };
    const snapshot = snapshotDelete(beforeHead, afterDelete)!;

    // Undoing into the still-empty input restores the card and its origin.
    const restored = undoBatch(snapshot, afterDelete);
    expect(restored).not.toBeNull();
    expect(applyAll(afterDelete.document, restored!.commands).origins).toEqual([
      originA,
    ]);

    // Filling the input with another origin blocks Undo.
    const refilledWithOrigin: CanvasHead = {
      ...afterDelete,
      document: {
        ...afterDelete.document,
        origins: [{ ...originA, id: "origin-b", source_card_ids: ["card-b"] }],
      },
    };
    expect(undoBatch(snapshot, refilledWithOrigin)).toBeNull();

    // Filling the input with an enabled edge also blocks Undo.
    const refilledWithEdge: CanvasHead = {
      ...afterDelete,
      document: {
        ...afterDelete.document,
        edges: [
          {
            id: "edge-peer",
            from_node: "a",
            from_port: "out",
            to_node: "c",
            to_port: "in",
            to_plug: null,
            enabled: true,
            collection_mode: "direct",
            conversion_path: [],
          },
        ],
      },
    };
    expect(undoBatch(snapshot, refilledWithEdge)).toBeNull();
  });
});
