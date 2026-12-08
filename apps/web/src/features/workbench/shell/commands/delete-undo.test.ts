import { describe, expect, it } from "vitest";

import { artifactViewersFromPresentation } from "../../artifacts/artifact-viewer";
import {
  applyGraphCommandNormalized,
  type AuthoredGraphDocument,
  type AuthoredGraphNode,
} from "../../authoring/graph-document";
import type { GraphPresentation } from "../../artifacts/artifact-viewer";
import {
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
