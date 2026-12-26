import { describe, expect, it } from "vitest";

import type {
  ArtifactRef,
  CanvasCard,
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
import { hydrateAuthoredGraphDocument } from "../../authoring/saved-graph";
import {
  applyGraphCommandNormalized,
  type AuthoredGraphDocument,
  type AuthoredGraphNode,
} from "../../authoring/graph-document";
import { frameCardId } from "../../cell-canvas/graph-frame-cards";
import {
  deleteNoticeFor,
  documentAfterDelete,
  sameValue,
  snapshotDelete,
  undoBatch,
} from "./delete-undo";

const step = (
  id: string,
  x: number,
  graphId: string | null = null,
): AuthoredGraphNode => ({
  id,
  kind: "builtin",
  operator_id: "text.split",
  operator_version: 1,
  position: { x, y: 0 },
  layout: null,
  config: { separator: "," },
  input_plugs: [],
  artifact_type_bindings: [],
  refresh_generation: 0,
  graph_id: graphId,
});

const emptyCanvas = {
  graphs: [] as AuthoredGraphDocument["graphs"],
  cards: [] as AuthoredGraphDocument["cards"],
  bindings: [] as AuthoredGraphDocument["bindings"],
  notes: [] as AuthoredGraphDocument["notes"],
  views: [] as AuthoredGraphDocument["views"],
};

const document: AuthoredGraphDocument = {
  name: "Test",
  ...emptyCanvas,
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
  cards: [
    {
      id: "card",
      position: { x: 0, y: 300 },
      source: { kind: "output", node_id: "b", port: "result" },
      mode: "artifact",
    },
  ],
  notes: [
    {
      id: "note",
      position: { x: 0, y: 500 },
      layout: { width: 150, height: 100 },
      text: "Note",
      color: "#475569",
    },
  ],
};

function applyAll(
  doc: AuthoredGraphDocument,
  commands: readonly Parameters<typeof applyGraphCommandNormalized>[1][],
): AuthoredGraphDocument {
  return commands.reduce(applyGraphCommandNormalized, doc);
}

describe("delete undo", () => {
  it("restores Graph membership while keeping concurrent graph edits and assignments", () => {
    const grouped: AuthoredGraphDocument = {
      ...document,
      graphs: [{ id: "ocr", name: "OCR", color: "#475569" }],
      nodes: [step("a", 0, "ocr"), step("b", 400, "ocr"), step("c", 800)],
    };
    const after = documentAfterDelete(grouped, ["a"], []);
    const snapshot = snapshotDelete(grouped, after)!;
    const latest = applyAll(after, [
      { kind: "rename_graph", graph_id: "ocr", name: "Scan" },
      {
        kind: "assign_to_graph",
        graph_id: "ocr",
        members: [{ kind: "node", id: "c" }],
      },
    ]);
    const undo = undoBatch(snapshot, latest);
    const restored = applyAll(latest, undo!.commands);
    expect(restored.graphs[0]?.name).toBe("Scan");
    expect(
      restored.nodes
        .filter((node) => node.graph_id === "ocr")
        .map((node) => node.id)
        .sort(),
    ).toEqual(["a", "b", "c"]);

    const removed = documentAfterDelete(grouped, [frameCardId("ocr")], []);
    const other: AuthoredGraphDocument = {
      ...removed,
      graphs: [{ id: "other", name: "Other", color: "#475569" }],
      nodes: removed.nodes.map((node) =>
        node.id === "a" ? { ...node, graph_id: "other" } : node,
      ),
    };
    const revived = undoBatch(snapshotDelete(grouped, removed)!, other);
    const back = applyAll(other, revived!.commands);
    expect(back.graphs.map((graph) => graph.id).sort()).toEqual([
      "ocr",
      "other",
    ]);
    expect(back.nodes.find((node) => node.id === "a")?.graph_id).toBe("other");
    expect(back.nodes.find((node) => node.id === "b")?.graph_id).toBe("ocr");
  });

  it("brings two wired cards and the pipe between them back with the same ids", () => {
    const after = documentAfterDelete(document, ["a", "b"], []);
    expect(after.nodes.map((node) => node.id)).toEqual(["c"]);
    const snapshot = snapshotDelete(document, after);
    expect(snapshot?.cardCount).toBe(2);
    expect(snapshot?.edges.map((edge) => edge.id).sort()).toEqual([
      "a-b",
      "b-c",
    ]);
    // The output card followed b, so its source went with it.
    expect(snapshot?.changedCards.map(({ before }) => before.id)).toEqual([
      "card",
    ]);

    const batch = undoBatch(snapshot!, after);
    expect(batch).not.toBeNull();
    const restored = applyAll(after, batch!.commands);
    expect(restored.nodes.map((node) => node.id).sort()).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(restored.edges.map((edge) => edge.id).sort()).toEqual([
      "a-b",
      "b-c",
    ]);
    expect(restored.cards[0]?.source).toMatchObject({
      kind: "output",
      node_id: "b",
      port: "result",
    });
    expect(batch!.restored.nodeIds).toEqual(["a", "b"]);
  });

  it("refuses once a peer edits a neighbour", () => {
    const after = documentAfterDelete(document, ["a", "b"], []);
    const snapshot = snapshotDelete(document, after)!;
    const edited = applyGraphCommandNormalized(after, {
      kind: "update_node_configuration",
      node_id: "c",
      field: "separator",
      value: ";",
    });
    expect(undoBatch(snapshot, edited)).toBeNull();
  });

  it("still undoes after a peer only moves a neighbour", () => {
    const after = documentAfterDelete(document, ["a", "b"], []);
    const snapshot = snapshotDelete(document, after)!;
    const moved = applyGraphCommandNormalized(after, {
      kind: "move_nodes",
      positions: [{ node_id: "c", x: 900, y: 40 }],
    });
    expect(undoBatch(snapshot, moved)).not.toBeNull();
  });

  it("refuses when a removed id is in use again", () => {
    const after = documentAfterDelete(document, ["a"], []);
    const snapshot = snapshotDelete(document, after)!;
    const reused = applyGraphCommandNormalized(after, {
      kind: "add_node",
      node: step("a", 10),
    });
    expect(undoBatch(snapshot, reused)).toBeNull();
  });

  it("puts back a note and a lone pipe", () => {
    const after = documentAfterDelete(document, ["note"], ["b-c"]);
    const snapshot = snapshotDelete(document, after)!;
    expect(snapshot.cardCount).toBe(1);
    expect(snapshot.pipeCount).toBe(1);
    const batch = undoBatch(snapshot, after)!;
    expect(batch.restored.noteIds).toEqual(["note"]);
    expect(applyAll(after, batch.commands).edges).toHaveLength(2);
  });

  it("returns no snapshot when nothing was removed", () => {
    expect(
      snapshotDelete(document, documentAfterDelete(document, ["missing"], [])),
    ).toBe(null);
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
    ...emptyCanvas,
    nodes: [step("b", 0)],
    edges: [],
    origins: [],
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

  const previewCard = (
    source: CanvasCard["source"] = {
      kind: "output",
      node_id: "b",
      port: "result",
    },
  ): CanvasCard => ({
    id: "card",
    position: { x: 0, y: 300 },
    source,
    mode: "artifact",
    title: "Scan",
  });

  const previewHead = (
    source: CanvasCard["source"] = {
      kind: "output",
      node_id: "b",
      port: "result",
    },
  ): AuthoredGraphDocument => ({
    ...authored,
    cards: [previewCard(source)],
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
    head: AuthoredGraphDocument,
    nodes: ReturnType<typeof producers>,
    originEdges: readonly ArtifactOriginEdge[] = [],
  ) => documentAfterDelete(head, [], ["card-link-card"], originEdges, nodes);

  it("freezes what the card showed and keeps the card itself", () => {
    const head = previewHead();
    const after = unlink(head, producers(single));
    expect(after.cards).toHaveLength(1);
    expect(after.cards[0]?.source).toEqual({
      kind: "artifact",
      artifact_ref: single,
    });
    expect(after.cards[0]?.title).toBe("Scan");
    expect(after.cards[0]?.position).toEqual({ x: 0, y: 300 });

    const snapshot = snapshotDelete(head, after);
    expect(snapshot).not.toBeNull();
    expect(snapshot?.cardCount).toBe(0);
    expect(snapshot?.cards).toEqual([]);
    expect(snapshot?.changedCards.map(({ after }) => after.id)).toEqual([
      "card",
    ]);

    const batch = undoBatch(snapshot!, after);
    expect(batch).not.toBeNull();
    const restored = applyAll(after, batch!.commands);
    expect(restored.cards[0]?.source).toMatchObject({
      kind: "output",
      node_id: "b",
      port: "result",
    });
    expect(restored.cards[0]?.title).toBe("Scan");
  });

  it("freezes a whole sequence and gives the link back on undo", () => {
    const head = previewHead();
    const after = unlink(head, producers(sequence));
    expect(after.cards[0]?.source).toEqual({
      kind: "artifact",
      artifact_ref: sequence,
    });
    const snapshot = snapshotDelete(head, after)!;
    const batch = undoBatch(snapshot, after)!;
    const restored = applyAll(after, batch.commands);
    expect(restored.cards[0]?.source).toMatchObject({
      kind: "output",
      node_id: "b",
      port: "result",
    });
  });

  it("removes an empty preview with its feed and puts both back on undo", () => {
    const head = previewHead();
    const after = unlink(head, producers(null));
    expect(after.cards).toEqual([]);

    const snapshot = snapshotDelete(head, after)!;
    expect(snapshot.cards.map((card) => card.id)).toEqual(["card"]);
    expect(snapshot.changedCards).toEqual([]);

    const batch = undoBatch(snapshot, after)!;
    expect(batch.restored.cardIds).toEqual(["card"]);
    const restored = applyAll(after, batch.commands);
    expect(restored.cards.map((card) => card.id)).toEqual(["card"]);
    expect(restored.cards[0]?.source).toMatchObject({
      kind: "output",
      node_id: "b",
      port: "result",
    });
  });

  it("keeps an empty preview a step still reads from", () => {
    const head = previewHead();
    const after = unlink(head, producers(null), [originEdge]);
    expect(after.cards).toHaveLength(1);

    const snapshot = snapshotDelete(head, after)!;
    expect(snapshot.cards).toEqual([]);
    expect(snapshot.changedCards.map(({ before }) => before.id)).toEqual([
      "card",
    ]);

    const batch = undoBatch(snapshot, after)!;
    const restored = applyAll(after, batch.commands);
    expect(restored.cards.map((card) => card.id)).toEqual(["card"]);
  });

  it("keeps an empty preview an input still names it in", () => {
    const head: AuthoredGraphDocument = {
      ...previewHead(),
      origins: [
        {
          id: "origin-1",
          to_node: "b",
          to_port: "text",
          to_plug: null,
          collection_mode: "direct",
          role: "constant",
          value: single,
          source_card_ids: ["card"],
          conversion_path: [],
        },
      ],
    };
    const after = unlink(head, producers(null));
    expect(after.cards.map((card) => card.id)).toEqual(["card"]);
    expect(after.origins).toHaveLength(1);
    const snapshot = snapshotDelete(head, after)!;
    expect(snapshot.cards).toEqual([]);
    expect(undoBatch(snapshot, after)).not.toBeNull();
  });

  it("refuses once a peer edits what the unlink froze onto the card", () => {
    const head = previewHead();
    const after = unlink(head, producers(single));
    const snapshot = snapshotDelete(head, after)!;
    const edited: AuthoredGraphDocument = {
      ...after,
      cards: after.cards.map((card) =>
        card.id === "card"
          ? {
              ...card,
              source: { kind: "artifact", artifact_ref: sequence },
            }
          : card,
      ),
    };
    expect(undoBatch(snapshot, edited)).toBeNull();

    const retitled: AuthoredGraphDocument = {
      ...after,
      cards: after.cards.map((card) =>
        card.id === "card" ? { ...card, title: "Someone else named it" } : card,
      ),
    };
    expect(undoBatch(snapshot, retitled)).toBeNull();

    const removed: AuthoredGraphDocument = { ...after, cards: [] };
    expect(undoBatch(snapshot, removed)).toBeNull();
  });

  it("still undoes when a peer only moves the card the unlink froze", () => {
    const head = previewHead();
    const after = unlink(head, producers(single));
    const snapshot = snapshotDelete(head, after)!;
    const moved: AuthoredGraphDocument = {
      ...after,
      cards: after.cards.map((card) =>
        card.id === "card" ? { ...card, position: { x: 640, y: 80 } } : card,
      ),
    };
    const batch = undoBatch(snapshot, moved);
    expect(batch).not.toBeNull();
    const restored = applyAll(moved, batch!.commands);
    expect(restored.cards[0]?.position).toEqual({ x: 640, y: 80 });
    expect(restored.cards[0]?.source).toMatchObject({
      kind: "output",
      node_id: "b",
      port: "result",
    });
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
    expect(
      deleteNoticeFor(
        snapshotDelete(head, unlink(head, producers(null), [originEdge]))!,
        [],
      ),
    ).toEqual({ kind: "notice.unlinkedSnapshot", count: 1 });
    expect(
      deleteNoticeFor(
        snapshotDelete(head, documentAfterDelete(head, ["b"], []))!,
        ["b"],
      ),
    ).toEqual({ kind: "notice.deleted", count: 1 });
  });

  it("leaves an ordinary delete of a step and its card alone", () => {
    const head = previewHead();
    const after = documentAfterDelete(head, ["b"], []);
    const snapshot = snapshotDelete(head, after)!;
    expect(snapshot.changedCards.map(({ before }) => before.id)).toEqual([
      "card",
    ]);
    expect(after.cards[0]?.source).toBeNull();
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
      role: "constant" as const,
      conversion_path: [],
      source_card_ids: ["card-a"],
    };
    const beforeHead: AuthoredGraphDocument = {
      ...document,
      edges: [],
      origins: [originA],
      cards: [
        {
          id: "card-a",
          position: { x: 0, y: 0 },
          title: "Format A",
          source: { kind: "artifact", artifact_ref: originA.value },
          mode: "artifact",
        },
      ],
    };
    const afterDelete: AuthoredGraphDocument = {
      ...beforeHead,
      origins: [],
      cards: [],
    };
    const snapshot = snapshotDelete(beforeHead, afterDelete)!;

    const restored = undoBatch(snapshot, afterDelete);
    expect(restored).not.toBeNull();
    expect(applyAll(afterDelete, restored!.commands).origins).toEqual([
      originA,
    ]);

    const refilledWithOrigin: AuthoredGraphDocument = {
      ...afterDelete,
      origins: [{ ...originA, id: "origin-b", source_card_ids: ["card-b"] }],
    };
    expect(undoBatch(snapshot, refilledWithOrigin)).toBeNull();

    const refilledWithEdge: AuthoredGraphDocument = {
      ...afterDelete,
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
    };
    expect(undoBatch(snapshot, refilledWithEdge)).toBeNull();
  });
});
