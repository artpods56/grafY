import { describe, expect, it } from "vitest";
import type { CanvasOrigin } from "@/lib/api";
import {
  ARTIFACT_CARD_NODE_TYPE,
  ARTIFACT_CARD_EDGE_TYPE,
  CARD_INPUT_HANDLE_ID,
  canvasFromCardLayer,
  cardLayerFromCanvas,
  type ArtifactCardCanvasState,
  type ArtifactCardNode,
} from "./card-presentation";
import { cardArtifactRefs } from "./artifact-card";
import {
  collectArtifactCards,
  ungroupArtifactCard,
  tidyArtifactCards,
  artifactGroupingDisabledReason,
} from "./artifact-grouping";

function card(id: string, x: number, selected = true): ArtifactCardNode {
  return {
    id,
    type: ARTIFACT_CARD_NODE_TYPE,
    selected,
    position: { x, y: 100 },
    data: {
      mode: null,
      layout: { width: 250 },
      artifactRef: {
        artifact_id: id,
        artifact_type: "file.png",
        schema_version: 1,
      },
    },
  };
}

function canvas(): ArtifactCardCanvasState {
  return {
    views: [],
    nodes: [card("b", 400), card("a", 100), card("other", 900, false)],
    edges: [],
    bindings: [],
    notes: [],
  };
}

describe("artifact grouping", () => {
  it("ungroups a table sequence into readable cards without overlapping rows", () => {
    const state = canvas();
    state.nodes = [0, 1, 2].map((index) => ({
      ...card(`table-${index}`, index * 100),
      data: {
        mode: null,
        layout: null,
        artifactRef: {
          artifact_id: `table-${index}`,
          artifact_type: "table.data",
          schema_version: 1,
        },
      },
    }));
    const grouped = collectArtifactCards({ state, origins: [] });
    const stack = grouped.nodes.find((node) => node.selected);
    if (!stack) throw new Error("Table sequence missing");
    const ungrouped = ungroupArtifactCard({
      state: grouped,
      origins: [],
      nodeId: stack.id,
    });
    expect(ungrouped.nodes.map((node) => node.data.layout?.width)).toEqual([
      600, 600, 600,
    ]);
    expect(
      ungrouped.nodes.map((node) => ({
        x: node.position.x - stack.position.x,
        y: node.position.y - stack.position.y,
      })),
    ).toEqual([
      { x: 0, y: 0 },
      { x: 664, y: 0 },
      { x: 0, y: 448 },
    ]);
    expect(
      ungrouped.nodes.map((node) => {
        const first = cardArtifactRefs(node.data.artifactRef)[0];
        if (!first) throw new Error("expected an artifact ref");
        return first.artifact_id;
      }),
    ).toEqual(["table-0", "table-1", "table-2"]);
  });
  it("replaces selected cards, persists the sequence, and ungroups in its current order", () => {
    const state = canvas();
    const grouped = collectArtifactCards({ state, origins: [] });
    expect(grouped.nodes).toHaveLength(2);
    expect(
      grouped.nodes.some((node) => node.id === "a" || node.id === "b"),
    ).toBe(false);
    const stack = grouped.nodes.find((node) => node.selected);
    if (!stack) throw new Error("Selected stack missing");
    expect(stack.id).toMatch(/^card-/);
    expect(
      cardArtifactRefs(stack.data.artifactRef).map((ref) => ref.artifact_id),
    ).toEqual(["a", "b"]);
    expect(canvasFromCardLayer(grouped).cards).toHaveLength(2);
    const value = stack.data.artifactRef;
    if (!value || !("item_refs" in value)) throw new Error("Sequence missing");
    stack.data.artifactRef = {
      ...value,
      item_refs: [...value.item_refs].reverse(),
    };
    const reopened = cardLayerFromCanvas(canvasFromCardLayer(grouped));
    const ungrouped = ungroupArtifactCard({
      state: reopened,
      origins: [],
      nodeId: stack.id,
    });
    expect(ungrouped.nodes).toHaveLength(3);
    const restored = ungrouped.nodes.filter((node) => node.selected);
    for (const node of restored) expect(node.id).toMatch(/^card-/);
    expect(
      restored.map((node) => {
        const first = cardArtifactRefs(node.data.artifactRef)[0];
        if (!first) throw new Error("expected an artifact ref");
        return first.artifact_id;
      }),
    ).toEqual(["b", "a"]);
    const [leftCard, rightCard] = restored;
    if (!leftCard || !rightCard) throw new Error("expected two restored cards");
    expect(leftCard.position.x).toBeLessThan(rightCard.position.x);
    const otherState = state.nodes[2];
    if (!otherState) throw new Error("expected the unselected card");
    expect(ungrouped.nodes.find((node) => node.id === "other")).toMatchObject({
      data: reopened.nodes.find((node) => node.id === "other")?.data,
      position: otherState.position,
    });
    expect(state.nodes).toHaveLength(3);
  });

  it("refuses mixed contracts and leaves selection intact", () => {
    const state = canvas();
    const mixed = state.nodes[0];
    if (!mixed) throw new Error("expected a first card");
    mixed.data.artifactRef = {
      artifact_id: "b",
      artifact_type: "file.jpeg",
      schema_version: 1,
    };
    expect(collectArtifactCards({ state, origins: [] })).toBe(state);
  });

  it("does not collect or ungroup cards carrying an input origin", () => {
    const state = canvas();
    const firstCard = state.nodes[0];
    if (!firstCard) throw new Error("expected a first card");
    const value = firstCard.data.artifactRef;
    if (!value) throw new Error("Artifact missing");
    const origin: CanvasOrigin = {
      id: "origin",
      collection_mode: "direct",
      conversion_path: [],
      to_node: "sink",
      to_port: "files",
      role: "constant",
      value,
    };
    expect(collectArtifactCards({ state, origins: [origin] })).toBe(state);
    const grouped = collectArtifactCards({ state, origins: [] });
    const stack = grouped.nodes.find((node) => node.selected);
    if (!stack) throw new Error("Stack missing");
    expect(
      ungroupArtifactCard({
        state: grouped,
        origins: [origin],
        nodeId: stack.id,
      }),
    ).toBe(grouped);
    expect(
      artifactGroupingDisabledReason({
        cards: [stack],
        state: grouped,
        origins: [origin],
      }),
    ).toContain("Disconnect");
  });

  it("snapshots producer-fed cards into a sequence and drops the feeds", () => {
    const state = canvas();
    state.edges = [
      {
        id: "feed",
        type: ARTIFACT_CARD_EDGE_TYPE,
        source: "producer",
        target: "a",
        targetHandle: CARD_INPUT_HANDLE_ID,
        data: { sourcePortName: "file" },
      },
    ];
    const grouped = collectArtifactCards({ state, origins: [] });
    const stack = grouped.nodes.find((node) => node.selected);
    expect(
      cardArtifactRefs(stack?.data.artifactRef).map((ref) => ref.artifact_id),
    ).toEqual(["a", "b"]);
    expect(grouped.edges).toEqual([]);
  });

  it("puts one artifact card into a sequence", () => {
    const state = canvas();
    state.nodes = [card("only", 0)];
    const grouped = collectArtifactCards({ state, origins: [] });
    const stack = grouped.nodes.find((node) => node.selected);
    expect(stack?.data.artifactRef).toMatchObject({
      artifact_type: "file.png",
      item_refs: [{ artifact_id: "only" }],
    });
  });

  it("collects markdown answers that only exist on producer cards", () => {
    const answer = (id: string, x: number): ArtifactCardNode => ({
      id,
      type: ARTIFACT_CARD_NODE_TYPE,
      selected: true,
      position: { x, y: 0 },
      data: { mode: "artifact", layout: null, artifactRef: null },
    });
    const state: ArtifactCardCanvasState = {
      views: [],
      nodes: [answer("a1", 0), answer("a2", 240)],
      edges: ["a1", "a2"].map((id) => ({
        id: `feed-${id}`,
        type: ARTIFACT_CARD_EDGE_TYPE,
        source: `answer-${id}`,
        target: id,
        targetHandle: CARD_INPUT_HANDLE_ID,
        data: { sourcePortName: "answer" },
      })),
      bindings: [],
      notes: [],
    };
    const grouped = collectArtifactCards({
      state,
      origins: [],
      values: {
        a1: {
          artifact_id: "answer-a",
          artifact_type: "text.markdown",
          schema_version: 1,
        },
        a2: {
          artifact_id: "answer-b",
          artifact_type: "text.markdown",
          schema_version: 1,
        },
      },
    });
    const stack = grouped.nodes.find((node) => node.selected);
    expect(stack?.data.artifactRef).toMatchObject({
      artifact_type: "text.markdown",
      item_refs: [{ artifact_id: "answer-a" }, { artifact_id: "answer-b" }],
    });
    expect(grouped.edges).toEqual([]);
  });

  it("preserves custom width and bodyHeight when grouping and ungrouping a resized sequence", () => {
    const state = canvas();
    const first = state.nodes[0];
    if (!first) throw new Error("expected first card");
    first.data = {
      ...first.data,
      layout: { width: 275, bodyHeight: 400 },
    };
    const grouped = collectArtifactCards({ state, origins: [] });
    const stack = grouped.nodes.find((node) => node.selected);
    expect(stack?.data.layout).toEqual({ width: 275, bodyHeight: 400 });

    const ungrouped = ungroupArtifactCard({
      state: grouped,
      origins: [],
      nodeId: stack!.id,
    });
    const restored = ungrouped.nodes.filter((node) => node.selected);
    expect(restored.map((node) => node.data.layout)).toEqual([
      { width: 275, bodyHeight: 400 },
      { width: 275, bodyHeight: 400 },
    ]);
  });

  it.each([
    ["the Graph its cards share", ["flow", "flow"], "flow"],
    ["the open canvas when they do not share one", ["flow", null], null],
  ])("puts a sequence into %s", (_, graphIds, expected) => {
    const state = canvas();
    state.nodes = [card("a", 100), card("b", 400)].map((node, index) => ({
      ...node,
      graphId: graphIds[index] ?? null,
    }));

    const grouped = collectArtifactCards({ state, origins: [] });
    const stack = grouped.nodes[0]!;
    const ungrouped = ungroupArtifactCard({
      state: grouped,
      origins: [],
      nodeId: stack.id,
    });

    expect(stack.graphId).toBe(expected);
    expect(ungrouped.nodes.map((node) => node.graphId)).toEqual([
      expected,
      expected,
    ]);
  });

  it("tidies only selected cards and keeps values and connections unchanged", () => {
    const state = canvas();
    const moved = state.nodes[0];
    if (!moved) throw new Error("expected a first card");
    moved.position = { x: 105, y: 105 };
    const next = tidyArtifactCards(state);
    const nextFirst = next.nodes[0];
    if (!nextFirst) throw new Error("expected a first tidied card");
    expect(nextFirst.position).not.toEqual(moved.position);
    expect(next.nodes.map((node) => node.data)).toEqual(
      state.nodes.map((node) => node.data),
    );
    expect(next.nodes[2]).toBe(state.nodes[2]);
    expect(next.edges).toBe(state.edges);
  });
});
