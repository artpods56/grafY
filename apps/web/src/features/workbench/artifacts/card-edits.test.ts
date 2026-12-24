import { describe, expect, it } from "vitest";

import {
  ANNOTATION_NODE_TYPE,
  DEFAULT_ANNOTATION_COLOR,
  type AnnotationNode,
} from "../authoring/annotations";
import {
  cardLayerFromPresentation,
  presentationFromCardLayer,
  ARTIFACT_CARD_EDGE_TYPE,
  ARTIFACT_CARD_NODE_TYPE,
  type ArtifactCardCanvasState,
  type ArtifactCardEdge,
  type ArtifactCardNode,
} from "./card-presentation";
import {
  duplicateArtifactCards,
  withAnnotationColor,
  withAnnotationLayout,
  withAnnotationText,
  withCardArtifactRef,
  withCardArtifactRefs,
  withCardBindingSaved,
  withCardEdge,
  withCardEdgeRoute,
  withCardLayout,
  withCardMode,
  withCardTitle,
  withoutAnnotation,
  withoutCard,
  withoutCardBinding,
  withoutCardEdgesFromNodes,
} from "./card-edits";
import type { ArtifactCardBinding } from "./artifact-interactions";

function card(
  id: string,
  overrides: Partial<ArtifactCardNode["data"]> = {},
): ArtifactCardNode {
  return {
    id,
    type: ARTIFACT_CARD_NODE_TYPE,
    position: { x: 0, y: 0 },
    data: { layout: null, mode: "table", ...overrides },
  };
}

function cardEdge(
  id: string,
  source: string,
  target: string,
  overrides: Partial<ArtifactCardEdge["data"]> = {},
): ArtifactCardEdge {
  return {
    id,
    type: ARTIFACT_CARD_EDGE_TYPE,
    source,
    target,
    data: { sourcePortName: "result", ...overrides },
  };
}

function annotation(id: string): AnnotationNode {
  return {
    id,
    type: ANNOTATION_NODE_TYPE,
    position: { x: 0, y: 0 },
    data: {
      kind: "text",
      layout: { width: 200, height: 100 },
      text: "note",
      title: "",
      color: DEFAULT_ANNOTATION_COLOR,
    },
  };
}

function binding(id: string, sourceCardId: string): ArtifactCardBinding {
  return {
    id,
    sourceCardId,
    targetCardId: "card-b",
    mappings: [],
    effects: [],
    emptySelection: "show_all",
  };
}

function state(
  overrides: Partial<ArtifactCardCanvasState> = {},
): ArtifactCardCanvasState {
  return {
    views: [],
    nodes: [],
    edges: [],
    bindings: [],
    annotations: [],
    ...overrides,
  };
}

describe("artifact card presentation edits", () => {
  it("replaces only the addressed node and leaves the input state alone", () => {
    const current = state({ nodes: [card("a"), card("b")] });

    const next = withCardLayout(current, "a", {
      width: 320,
      bodyHeight: 240,
    });

    expect(next.nodes[0]?.data?.layout).toEqual({
      width: 320,
      bodyHeight: 240,
    });
    expect(next.nodes[1]).toBe(current.nodes[1]);
    expect(current.nodes[0]?.data?.layout).toBeNull();
  });

  it("sets the display mode on the addressed card", () => {
    const next = withCardMode(
      state({ nodes: [card("a", { mode: "table" }), card("b")] }),
      "a",
      "image",
    );

    expect(next.nodes.map((node) => node.data.mode)).toEqual([
      "image",
      "table",
    ]);
  });

  it("sets, trims, clears, and round-trips a card title", () => {
    const initial = state({
      nodes: [card("card-a"), card("card-b")],
    });
    const named = withCardTitle(initial, "card-a", "  Custom Prompt  ");
    expect(named.nodes[0]?.data?.title).toBe("Custom Prompt");
    expect(named.nodes[1]?.data?.title).toBeUndefined();

    const serialized = presentationFromCardLayer(named);
    expect(serialized.cards[0]?.title).toBe("Custom Prompt");
    expect(serialized.cards[1]?.title).toBeUndefined();

    const hydrated = cardLayerFromPresentation(serialized);
    expect(hydrated.nodes[0]?.data?.title).toBe("Custom Prompt");
    expect(hydrated.nodes[1]?.data?.title).toBeNull();

    const cleared = withCardTitle(named, "card-a", "   ");
    expect(cleared.nodes[0]?.data?.title).toBeNull();
  });

  it("treats an omitted projection as keep and a null projection as clear", () => {
    const withProjection = state({
      edges: [cardEdge("e1", "a", "b", { projection: { path: ["rows"] } })],
    });

    const kept = withCardEdge(withProjection, "e1", {});
    const cleared = withCardEdge(withProjection, "e1", { projection: null });

    expect(kept.edges[0]?.data?.projection).toEqual({ path: ["rows"] });
    expect(cleared.edges[0]?.data?.projection).toBeUndefined();
  });

  it("defaults a missing source port name instead of leaving it undefined", () => {
    const current = state({
      edges: [
        {
          id: "e1",
          type: ARTIFACT_CARD_EDGE_TYPE,
          source: "a",
          target: "b",
          data: {} as ArtifactCardEdge["data"],
        },
      ],
    });

    const next = withCardEdge(current, "e1", {});

    expect(next.edges[0]?.data?.sourcePortName).toBe("");
  });

  it("stores a route offset on the addressed edge only", () => {
    const current = state({
      edges: [cardEdge("e1", "a", "b"), cardEdge("e2", "a", "c")],
    });

    const next = withCardEdgeRoute(current, "e2", { x: 12, y: -8 });

    expect(next.edges[0]?.data?.routeOffset).toBeUndefined();
    expect(next.edges[1]?.data?.routeOffset).toEqual({ x: 12, y: -8 });
  });

  it("keeps an edited link in its place and puts a new one at the end", () => {
    const current = state({
      bindings: [binding("b1", "card-a"), binding("b2", "card-c")],
    });

    const edited = withCardBindingSaved(current, {
      ...binding("b1", "card-z"),
      effects: ["highlight"],
    });
    const added = withCardBindingSaved(current, binding("b3", "card-d"));

    expect(edited.bindings.map((item) => item.id)).toEqual(["b1", "b2"]);
    expect(edited.bindings.map((item) => item.sourceCardId)).toEqual([
      "card-z",
      "card-c",
    ]);
    expect(added.bindings.map((item) => item.id)).toEqual(["b1", "b2", "b3"]);
    expect(current.bindings).toHaveLength(2);
  });

  it("removes one link and leaves the cards and the other links alone", () => {
    const current = state({
      nodes: [card("a"), card("b")],
      edges: [cardEdge("e1", "a", "b")],
      bindings: [binding("b1", "card-a"), binding("b2", "card-c")],
    });

    const next = withoutCardBinding(current, "b1");

    expect(next.bindings.map((item) => item.id)).toEqual(["b2"]);
    expect(next.nodes).toBe(current.nodes);
    expect(next.edges).toBe(current.edges);
    expect(withoutCardBinding(next, "never-there").bindings).toEqual(
      next.bindings,
    );
  });

  it("removes a card with the edges and bindings that named it", () => {
    const current = state({
      nodes: [card("a"), card("b")],
      edges: [
        cardEdge("into-a", "x", "a"),
        cardEdge("out-of-a", "a", "b"),
        cardEdge("b-to-itself", "b", "b"),
      ],
      bindings: [binding("from-a", "a"), binding("from-b", "b")],
    });

    const next = withoutCard(current, "a");

    expect(next.nodes.map((node) => node.id)).toEqual(["b"]);
    expect(next.edges.map((edge) => edge.id)).toEqual(["b-to-itself"]);
    expect(next.bindings.map((item) => item.id)).toEqual(["from-b"]);
  });

  it("drops card edges leaving removed workflow nodes but keeps incoming ones", () => {
    const current = state({
      edges: [
        cardEdge("from-node", "node-1", "a"),
        cardEdge("from-other", "node-2", "b"),
        cardEdge("to-node", "b", "node-1"),
      ],
    });

    const next = withoutCardEdgesFromNodes(current, ["node-1", "node-2"]);

    expect(next.edges.map((edge) => edge.id)).toEqual(["to-node"]);
    expect(next.nodes.map((node) => node.id)).toEqual(
      current.nodes.map((node) => node.id),
    );
  });

  it("keeps the card state identical when no removed node sourced a card link", () => {
    const current = state({ edges: [cardEdge("from-node", "node-1", "a")] });

    expect(withoutCardEdgesFromNodes(current, ["node-9"])).toBe(current);
    expect(withoutCardEdgesFromNodes(current, [])).toBe(current);
  });

  it("edits annotation presentation without touching siblings", () => {
    const current = state({
      annotations: [annotation("n1"), annotation("n2")],
    });

    const moved = withAnnotationLayout(current, "n1", {
      width: 400,
      height: 120,
    });
    const written = withAnnotationText(moved, "n1", "renamed");
    const coloured = withAnnotationColor(written, "n1", "#b45309");
    const removed = withoutAnnotation(coloured, "n2");

    expect(removed.annotations.map((node) => node.id)).toEqual(["n1"]);
    expect(removed.annotations[0]?.data).toMatchObject({
      layout: { width: 400, height: 120 },
      text: "renamed",
      color: "#b45309",
    });
    expect(current.annotations[0]?.data?.text).toBe("note");
  });
});

describe("duplicateArtifactCards", () => {
  it("gives a copied binding a new ID and points it at both copied cards", () => {
    const original = binding("card-binding-original", "card-a");
    const current = state({
      nodes: [card("card-a"), card("card-b")],
      bindings: [original],
    });
    const copies = new Map([
      ["card-a", "card-copy-a"],
      ["card-b", "card-copy-b"],
    ]);

    const copied = duplicateArtifactCards(current, copies, new Map());

    expect(copied.bindings).toEqual([
      original,
      {
        ...original,
        id: expect.stringMatching(/^card-binding-/),
        sourceCardId: "card-copy-a",
        targetCardId: "card-copy-b",
      },
    ]);
    expect(copied.bindings[1]?.id).not.toBe(original.id);
  });

  it.each([false, true])(
    "preserves the exact producer port when copying its card (copy producer: %s)",
    (copyProducer) => {
      const state: ArtifactCardCanvasState = {
        views: [],
        nodes: [card("card", { mode: "artifact", artifactRef: null })],
        edges: [
          cardEdge("feed", "producer", "card", {
            sourcePortName: "second-output",
            projection: { path: ["image"] },
          }),
        ],
        bindings: [],
        annotations: [],
      };
      const copied = duplicateArtifactCards(
        state,
        new Map([["card", "card-copy"]]),
        new Map(copyProducer ? [["producer", "producer-copy"]] : []),
      );
      const reloaded = cardLayerFromPresentation(
        presentationFromCardLayer(copied),
      );
      expect(reloaded.edges).toHaveLength(2);
      expect(
        reloaded.edges.find((edge) => edge.target === "card-copy"),
      ).toMatchObject({
        id: expect.stringMatching(/^card-link-/),
        source: copyProducer ? "producer-copy" : "producer",
        data: {
          sourcePortName: "second-output",
          projection: { path: ["image"] },
        },
      });
      expect(state.edges).toHaveLength(1);
    },
  );
});

const frozenRef = {
  artifact_id: "pic",
  artifact_type: "file.png",
  schema_version: 1,
};

it("freezes the shown output onto a card without touching anything else", () => {
  const state: ArtifactCardCanvasState = {
    views: [],
    nodes: [
      {
        id: "card",
        type: ARTIFACT_CARD_NODE_TYPE,
        position: { x: 40, y: 80 },
        selected: true,
        data: {
          layout: { width: 300, bodyHeight: 200, appendixHeight: 0 },
          mode: "table",
          title: "Scan",
        },
      },
      card("other", { artifactRef: frozenRef }),
    ],
    edges: [cardEdge("edge", "step", "card")],
    bindings: [],
    annotations: [],
  };
  const frozen = withCardArtifactRef(state, "card", frozenRef);
  expect(frozen.nodes[0]?.data).toEqual({
    layout: { width: 300, bodyHeight: 200, appendixHeight: 0 },
    mode: "table",
    title: "Scan",
    artifactRef: frozenRef,
  });
  // The card keeps its place, its selection and its wiring.
  expect(frozen.nodes[0]?.position).toEqual({ x: 40, y: 80 });
  expect(frozen.nodes[0]?.selected).toBe(true);
  expect(frozen.edges).toEqual(state.edges);
  expect(frozen.nodes[1]).toBe(state.nodes[1]);
  // A round trip through the saved presentation keeps the frozen artifacts.
  const reloaded = cardLayerFromPresentation(presentationFromCardLayer(frozen));
  expect(reloaded.nodes[0]?.data.artifactRef).toEqual(frozenRef);
});

it("writes several cards at once and leaves a state nobody changed alone", () => {
  const state: ArtifactCardCanvasState = {
    views: [],
    nodes: [card("a"), card("b")],
    edges: [],
    bindings: [],
    annotations: [],
  };
  const both = withCardArtifactRefs(state, [
    { nodeId: "a", artifactRef: frozenRef },
    { nodeId: "b", artifactRef: null },
  ]);
  expect(both.nodes[0]?.data.artifactRef).toEqual(frozenRef);
  expect(both.nodes[1]?.data.artifactRef).toBeNull();
  expect(withCardArtifactRefs(state, [])).toBe(state);
  // A card that is no longer on the canvas is simply skipped.
  expect(
    withCardArtifactRefs(state, [{ nodeId: "gone", artifactRef: frozenRef }]),
  ).toBe(state);
});

it("duplicates interaction bindings only between copied cards", () => {
  const binding: ArtifactCardBinding = {
    id: "binding",
    sourceCardId: "a",
    targetCardId: "b",
    mappings: [{ sourceField: "id", targetField: "id" }],
    effects: ["highlight"],
    emptySelection: "show_all",
  };
  const state: ArtifactCardCanvasState = {
    views: [],
    nodes: [card("a"), card("b")],
    edges: [],
    bindings: [binding],
    annotations: [],
  };
  const copied = duplicateArtifactCards(
    state,
    new Map([
      ["a", "a-copy"],
      ["b", "b-copy"],
    ]),
    new Map(),
  );
  const reloaded = cardLayerFromPresentation(presentationFromCardLayer(copied));
  expect(reloaded.bindings).toHaveLength(2);
  expect(reloaded.bindings[1]).toMatchObject({
    sourceCardId: "a-copy",
    targetCardId: "b-copy",
    mappings: binding.mappings,
  });
  expect(
    duplicateArtifactCards(state, new Map([["a", "a-copy"]]), new Map())
      .bindings,
  ).toEqual([binding]);
});
