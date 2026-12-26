import { describe, expect, it } from "vitest";

import type { CanvasCard, CanvasNote, ProjectView } from "@/lib/api";

import {
  applyGraphCommandNormalized,
  authoredGraphDocument,
  emptyCanvasDocument,
  type AuthoredGraphDocument,
} from "../authoring/graph-document";
import type { ArtifactCardBinding } from "./artifact-interactions";
import {
  withCardLayout,
  withCardMode,
  withCardTitle,
  withNoteText,
  withoutCard,
} from "./card-edits";
import {
  ARTIFACT_CARD_EDGE_TYPE,
  ARTIFACT_CARD_NODE_TYPE,
  CARD_INPUT_HANDLE_ID,
  canvasFromCardLayer,
  cardLayerCommands,
  cardLayerFromCanvas,
  type ArtifactCardCanvasState,
} from "./card-presentation";

const TABLE = {
  artifact_id: "00000000-0000-0000-0000-0000000000bb",
  artifact_type: "table.data",
  schema_version: 1,
  content_hash: "c".repeat(64),
};

function card(id: string, overrides: Partial<CanvasCard> = {}): CanvasCard {
  return {
    id,
    graph_id: null,
    position: { x: 0, y: 0 },
    layout: null,
    mode: null,
    title: null,
    source: null,
    ...overrides,
  };
}

function output(node_id: string, port = "out"): CanvasCard["source"] {
  return {
    kind: "output",
    node_id,
    port,
    projection: null,
    route_offset: null,
  };
}

function note(id: string, overrides: Partial<CanvasNote> = {}): CanvasNote {
  return {
    id,
    graph_id: null,
    position: { x: 0, y: 0 },
    layout: { width: 200, height: 100 },
    text: "note",
    color: "#475569",
    ...overrides,
  };
}

const EMPTY: ArtifactCardCanvasState = {
  nodes: [],
  edges: [],
  bindings: [],
  notes: [],
  views: [],
};

const BINDING: ArtifactCardBinding = {
  id: "card-binding-1",
  sourceCardId: "a",
  targetCardId: "b",
  mappings: [{ sourceField: "district", targetField: "district" }],
  effects: ["highlight", "focus"],
  emptySelection: "show_all",
};

describe("the card layer of a canvas", () => {
  it("draws a card's output source as a line and an artifact as its own", () => {
    const layer = cardLayerFromCanvas(
      {
        cards: [
          card("shown", {
            graph_id: "flow",
            position: { x: 412, y: -88 },
            layout: { width: 560, body_height: 240, appendix_height: 420 },
            mode: "raw",
            source: {
              kind: "output",
              node_id: "step",
              port: "items",
              projection: { path: ["role"] },
              route_offset: { x: 12, y: -8 },
            },
          }),
          card("held", { source: { kind: "artifact", artifact_ref: TABLE } }),
          card("lost"),
        ],
        bindings: [],
        notes: [],
        views: [],
      },
      new Set(["held"]),
    );

    expect(layer.nodes).toEqual([
      {
        id: "shown",
        type: ARTIFACT_CARD_NODE_TYPE,
        graphId: "flow",
        position: { x: 412, y: -88 },
        data: {
          layout: { width: 560, bodyHeight: 240, appendixHeight: 420 },
          mode: "raw",
          title: null,
          artifactRef: null,
        },
      },
      expect.objectContaining({
        id: "held",
        selected: true,
        data: expect.objectContaining({ artifactRef: TABLE }),
      }),
      expect.objectContaining({
        id: "lost",
        data: expect.objectContaining({ artifactRef: null }),
      }),
    ]);
    expect(layer.edges).toEqual([
      {
        id: "card-link-shown",
        type: ARTIFACT_CARD_EDGE_TYPE,
        source: "step",
        target: "shown",
        targetHandle: CARD_INPUT_HANDLE_ID,
        data: {
          sourcePortName: "items",
          projection: { path: ["role"] },
          routeOffset: { x: 12, y: -8 },
        },
      },
    ]);
  });

  it("goes back into the canvas unchanged, without anything of the runtime", () => {
    const canvas = {
      cards: [
        card("a", { graph_id: "flow", source: output("step"), title: "Rows" }),
        card("b", { source: { kind: "artifact", artifact_ref: TABLE } }),
      ],
      bindings: [
        {
          id: "card-binding-1",
          source_card_id: "a",
          target_card_id: "b",
          mappings: [{ source_field: "district", target_field: "district" }],
          effects: ["highlight" as const],
          empty_selection: "show_all" as const,
        },
      ],
      notes: [note("n", { graph_id: "flow" })],
      views: [],
    };
    const layer = cardLayerFromCanvas(canvas);
    Object.assign(layer.nodes[0]!.data, { run: "do-not-persist" });

    const saved = canvasFromCardLayer(layer);

    expect(saved).toEqual(canvas);
  });

  it("omits incomplete draft mappings and trims complete ones", () => {
    const layer = {
      ...cardLayerFromCanvas({
        cards: [card("a"), card("b")],
        bindings: [],
        notes: [],
        views: [],
      }),
      bindings: [
        {
          ...BINDING,
          mappings: [
            { sourceField: "", targetField: "" },
            { sourceField: "source_only", targetField: "" },
            { sourceField: "   ", targetField: "target_only" },
            { sourceField: "  name  ", targetField: "  label  " },
          ],
        },
      ],
    };

    const saved = canvasFromCardLayer(layer);

    expect(saved.bindings[0]?.mappings).toEqual([
      { source_field: "name", target_field: "label" },
    ]);
  });

  it.each([
    [
      { width: 520, appendixHeight: 300 },
      { width: 520, body_height: null, appendix_height: 300 },
    ],
    [
      { width: 150, bodyHeight: 75 },
      { width: 150, body_height: 75, appendix_height: null },
    ],
    [
      { width: 3000, bodyHeight: 3000 },
      { width: 1200, body_height: 1200, appendix_height: null },
    ],
  ])("saves the layout %o within the card's bounds", (layout, expected) => {
    const layer: ArtifactCardCanvasState = {
      ...EMPTY,
      nodes: [
        { id: "a", position: { x: 0, y: 0 }, data: { layout, mode: null } },
      ],
    };

    const saved = canvasFromCardLayer(layer);

    expect(saved.cards[0]?.layout).toEqual(expected);
  });
});

const VIEW: ProjectView = {
  id: "view",
  title: "Places",
  root: {
    kind: "split",
    id: "s0",
    axis: "row",
    ratio: 0.4,
    first: { kind: "leaf", pane_id: "pa" },
    second: { kind: "leaf", pane_id: "pb" },
  },
  panes: [
    { id: "pa", source: { kind: "card", card_id: "a" } },
    { id: "pb", source: { kind: "card", card_id: "b" } },
  ],
  coordinator_kind: "none",
  coordinator_node_id: null,
  coordinator_port: null,
};

describe("the commands an edit of the card layer writes", () => {
  const DOCUMENT: AuthoredGraphDocument = authoredGraphDocument({
    name: "Atlas",
    document: {
      ...emptyCanvasDocument(),
      graphs: [
        { id: "flow", name: "Flow", color: "#475569", empty_position: null },
      ],
      cards: [
        card("a", {
          graph_id: "flow",
          source: { kind: "artifact", artifact_ref: TABLE },
        }),
        card("b"),
        card("c"),
      ],
      bindings: [
        {
          id: "card-binding-1",
          source_card_id: "a",
          target_card_id: "b",
          mappings: [],
          effects: ["highlight"],
          empty_selection: "show_all",
        },
      ],
      notes: [note("n1"), note("n2")],
      views: [VIEW],
    },
  });

  function commandsOf(
    edit: (layer: ArtifactCardCanvasState) => ArtifactCardCanvasState,
  ) {
    return cardLayerCommands(DOCUMENT, edit(cardLayerFromCanvas(DOCUMENT)));
  }

  it("writes nothing when nothing changed", () => {
    const commands = commandsOf((layer) =>
      withCardMode({ ...layer, nodes: [...layer.nodes] }, "gone", "table"),
    );

    expect(commands).toEqual([]);
  });

  it("names only the fields one card changed", () => {
    const commands = commandsOf((layer) =>
      withCardTitle(withCardMode(layer, "a", "table"), "a", "Rows"),
    );

    expect(commands).toEqual([
      {
        kind: "update_card",
        card_id: "a",
        update: { mode: "table", title: "Rows" },
      },
    ]);
  });

  it("moves every dragged card and note in one command of each kind", () => {
    const commands = commandsOf((layer) => ({
      ...layer,
      nodes: layer.nodes.map((node) =>
        node.id === "c" ? node : { ...node, position: { x: 10, y: 20 } },
      ),
      notes: layer.notes.map((node) =>
        node.id === "n1" ? { ...node, position: { x: 5, y: 6 } } : node,
      ),
    }));

    expect(commands).toEqual([
      {
        kind: "move_cards",
        positions: [
          { card_id: "a", x: 10, y: 20 },
          { card_id: "b", x: 10, y: 20 },
        ],
      },
      { kind: "move_notes", positions: [{ note_id: "n1", x: 5, y: 6 }] },
    ]);
  });

  it("removes a card and leaves what falls with it to the document", () => {
    const commands = commandsOf((layer) => withoutCard(layer, "a"));

    expect(commands).toEqual([{ kind: "remove_cards", card_ids: ["a"] }]);
  });

  it("files a card and a note into one Graph together", () => {
    const commands = commandsOf((layer) => ({
      ...layer,
      nodes: layer.nodes.map((node) =>
        node.id === "b" ? { ...node, graphId: "flow" } : node,
      ),
      notes: layer.notes.map((node) =>
        node.id === "n2" ? { ...node, graphId: "flow" } : node,
      ),
    }));

    expect(commands).toEqual([
      {
        kind: "assign_to_graph",
        graph_id: "flow",
        members: [
          { kind: "card", id: "b" },
          { kind: "note", id: "n2" },
        ],
      },
    ]);
  });

  it("writes a new link and a changed View whole", () => {
    const renamed = { ...VIEW, title: "Renamed" };

    const commands = commandsOf((layer) => ({
      ...layer,
      bindings: [...layer.bindings, { ...BINDING, id: "card-binding-2" }],
      views: [renamed],
    }));

    expect(commands).toEqual([
      {
        kind: "upsert_binding",
        binding: expect.objectContaining({ id: "card-binding-2" }),
      },
      { kind: "upsert_view", view: renamed },
    ]);
  });

  it("gives the document the layer back when they are applied", () => {
    const edited = withNoteText(
      withCardLayout(withoutCard(cardLayerFromCanvas(DOCUMENT), "a"), "b", {
        width: 320,
        bodyHeight: 240,
      }),
      "n1",
      "written",
    );
    edited.nodes.push({
      id: "d",
      graphId: "flow",
      position: { x: 1, y: 2 },
      data: { layout: null, mode: "table", title: null, artifactRef: TABLE },
    });

    const next = cardLayerCommands(DOCUMENT, edited).reduce(
      applyGraphCommandNormalized,
      DOCUMENT,
    );

    expect(canvasFromCardLayer(cardLayerFromCanvas(next))).toEqual(
      canvasFromCardLayer(edited),
    );
  });
});
