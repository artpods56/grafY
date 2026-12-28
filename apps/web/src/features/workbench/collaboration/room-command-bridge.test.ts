import { describe, expect, it } from "vitest";

import type { CanvasDocument, CollaborativeHead } from "@/lib/api";

import {
  applyGraphCommandNormalized,
  authoredGraphDocument,
  type AuthoredGraphDocument,
  type GraphCommand,
} from "../authoring/graph-document";
import {
  applyRoomCommandsToHead,
  toLocalGraphCommand,
  toRoomGraphCommand,
  toRoomRenameGraphCommand,
  toRoomRenameProjectCommand,
  toRoomReplaceCanvasCommand,
  type RoomProjectCommand,
} from "./room-command-bridge";

const TABLE = { id: "table.data", schema_version: 2 };
const LAYOUT = { width: 420, body_height: 180, appendix_height: 260 };

/**
 * One Graph ("reports") that holds a step, a card and a note, an empty Graph,
 * and a step outside both.
 */
const canvas: CanvasDocument = {
  schema_version: 8,
  graphs: [
    { id: "reports", name: "Reports", color: "#475569", empty_position: null },
    {
      id: "empty",
      name: "Empty",
      color: "#475569",
      empty_position: { x: 900, y: 900 },
    },
  ],
  nodes: [
    {
      id: "inside",
      graph_id: "reports",
      kind: "builtin",
      operator_id: "reports.render",
      operator_version: 7,
      position: { x: 100, y: 100 },
      config: { threshold: 1, keep: "yes" },
      input_plugs: [
        { id: "plug-1", port: "rows" },
        { id: "plug-2", port: "rows" },
      ],
      refresh_generation: 4,
      artifact_type_bindings: [{ variable: "T", artifact_type: TABLE }],
    },
    {
      id: "outside",
      graph_id: null,
      kind: "builtin",
      operator_id: "demo.source",
      operator_version: 1,
      position: { x: 500, y: 100 },
      config: {},
      input_plugs: [],
      refresh_generation: 0,
      artifact_type_bindings: [],
    },
  ],
  edges: [
    {
      id: "edge-1",
      from_node: "outside",
      from_port: "rows",
      to_node: "inside",
      to_port: "rows",
      to_plug: "plug-1",
      enabled: true,
      collection_mode: "direct",
      conversion_path: [],
    },
  ],
  origins: [
    {
      id: "origin-1",
      to_node: "inside",
      to_port: "title",
      to_plug: null,
      role: "constant",
      value: {
        artifact_id: "00000000-0000-4000-8000-000000000001",
        artifact_type: "scalar.text",
        schema_version: 1,
      },
      collection_mode: "direct",
      conversion_path: [],
    },
  ],
  cards: [
    {
      id: "card-1",
      graph_id: "reports",
      position: { x: 100, y: 400 },
      source: null,
      layout: null,
      mode: null,
    },
  ],
  bindings: [
    {
      id: "card-binding-1",
      source_card_id: "card-1",
      target_card_id: "card-2",
      mappings: [{ source_field: "sheet", target_field: "sheet" }],
      effects: ["filter"],
      empty_selection: "show_all",
    },
  ],
  notes: [
    {
      id: "annotation-1",
      graph_id: "reports",
      position: { x: 300, y: 400 },
      layout: { width: 240, height: 120 },
      text: "Check the dates",
      color: "#475569",
    },
  ],
  views: [],
};

const document: AuthoredGraphDocument = authoredGraphDocument({
  name: "Archive",
  document: canvas,
});

const head: CollaborativeHead = {
  project_id: "99999999-9999-4999-8999-999999999991",
  room_epoch: "22222222-2222-4222-8222-222222222222",
  collaboration_sequence: 3,
  checkpoint_sequence: 3,
  checkpoint_revision: 1,
  name: "Archive",
  updated_at: "2026-08-07T12:00:00Z",
  document: canvas,
};

/** A step as authored, without a run's or the canvas's own state. */
const newNode: AuthoredGraphDocument["nodes"][number] = {
  id: "copy",
  graph_id: "reports",
  kind: "builtin",
  operator_id: "reports.render",
  operator_version: 7,
  position: { x: 80, y: 120 },
  config: { nested: { threshold: 3 } },
  input_plugs: [{ id: "plug-3", port: "rows" }],
  refresh_generation: 0,
  artifact_type_bindings: [{ variable: "T", artifact_type: TABLE }],
  layout: LAYOUT,
};

/** What each local edit says to the room, with what it replaces. */
const edits: readonly {
  readonly local: GraphCommand;
  readonly room: Record<string, unknown>;
}[] = [
  {
    local: { kind: "rename_project", name: "Atlas" },
    room: { name: "Atlas", expected_name: "Archive" },
  },
  {
    local: {
      kind: "create_graph",
      graph: {
        id: "maps",
        name: " Maps ",
        color: "#ef4444",
        empty_position: { x: 0, y: 0 },
      },
      members: [
        { kind: "node", id: "outside" },
        { kind: "card", id: "card-1" },
      ],
    },
    room: {
      graph_id: "maps",
      name: "Maps",
      color: "#EF4444",
      empty_position: { x: 0, y: 0 },
      member_assignments: [
        { kind: "node", id: "outside", expected_graph_id: null },
        { kind: "card", id: "card-1", expected_graph_id: "reports" },
      ],
    },
  },
  {
    local: { kind: "rename_graph", graph_id: "reports", name: "Yearbooks" },
    room: {
      graph_id: "reports",
      name: "Yearbooks",
      expected_name: "Reports",
    },
  },
  {
    local: {
      kind: "update_graph_style",
      graph_id: "reports",
      color: "#EF4444",
    },
    room: {
      graph_id: "reports",
      color: "#EF4444",
      expected_color: "#475569",
    },
  },
  {
    local: {
      kind: "move_empty_graph",
      graph_id: "empty",
      position: { x: 5, y: 6 },
    },
    room: { graph_id: "empty", position: { x: 5, y: 6 } },
  },
  {
    local: {
      kind: "assign_to_graph",
      graph_id: null,
      members: [
        { kind: "node", id: "inside" },
        { kind: "card", id: "card-1" },
        { kind: "note", id: "annotation-1" },
      ],
    },
    room: {
      graph_id: null,
      assignments: [
        { kind: "node", id: "inside", expected_graph_id: "reports" },
        { kind: "card", id: "card-1", expected_graph_id: "reports" },
        { kind: "note", id: "annotation-1", expected_graph_id: "reports" },
      ],
    },
  },
  {
    local: { kind: "dissolve_graph", graph_id: "reports" },
    room: {
      graph_id: "reports",
      expected_member_ids: ["inside", "card-1", "annotation-1"],
    },
  },
  {
    local: { kind: "remove_graph", graph_id: "reports" },
    room: {
      graph_id: "reports",
      expected_member_ids: ["inside", "card-1", "annotation-1"],
    },
  },
  { local: { kind: "add_node", node: newNode }, room: { node: newNode } },
  {
    local: {
      kind: "duplicate_nodes",
      duplicates: [{ source_node_id: "inside", node: newNode }],
    },
    room: { duplicates: [{ source_node_id: "inside", node: newNode }] },
  },
  {
    local: { kind: "remove_nodes", node_ids: ["inside"] },
    room: { node_ids: ["inside"] },
  },
  {
    local: {
      kind: "move_nodes",
      positions: [{ node_id: "inside", x: 40, y: 50 }],
    },
    room: { positions: [{ node_id: "inside", x: 40, y: 50 }] },
  },
  {
    local: {
      kind: "update_node_configuration",
      node_id: "inside",
      field: "threshold",
      value: 9,
    },
    room: {
      node_id: "inside",
      field: "threshold",
      value: 9,
      expected_value: 1,
    },
  },
  {
    local: { kind: "update_node_layout", node_id: "inside", layout: LAYOUT },
    room: { node_id: "inside", layout: LAYOUT, expected_layout: null },
  },
  {
    local: {
      kind: "update_node_configuration_and_input_plugs",
      node_id: "inside",
      config: { threshold: 2 },
      input_plugs: [{ id: "plug-1", port: "rows" }],
    },
    room: {
      node_id: "inside",
      config: { threshold: 2 },
      input_plugs: [{ id: "plug-1", port: "rows" }],
      expected_config: { threshold: 1, keep: "yes" },
      expected_plug_ids: ["plug-1", "plug-2"],
    },
  },
  {
    local: { kind: "refresh_node", node_id: "inside" },
    room: { node_id: "inside", expected_generation: 4 },
  },
  {
    local: {
      kind: "add_edge",
      edge: { ...document.edges[0]!, id: "edge-2", to_plug: "plug-2" },
    },
    room: {
      edge: { ...document.edges[0]!, id: "edge-2", to_plug: "plug-2" },
    },
  },
  {
    local: {
      kind: "update_edge",
      edge_id: "edge-1",
      update: { to_plug: "plug-2" },
    },
    room: {
      expected_edge: document.edges[0],
      edge: { ...document.edges[0]!, to_plug: "plug-2" },
    },
  },
  {
    local: { kind: "remove_edges", edge_ids: ["edge-1"] },
    room: { edge_ids: ["edge-1"] },
  },
  {
    local: {
      kind: "add_origin",
      origin: { ...document.origins[0]!, id: "origin-2", to_port: "subtitle" },
    },
    room: {
      origin: { ...document.origins[0]!, id: "origin-2", to_port: "subtitle" },
    },
  },
  {
    local: {
      kind: "update_origin",
      origin_id: "origin-1",
      update: { role: "example" },
    },
    room: {
      expected_origin: document.origins[0],
      origin: { ...document.origins[0]!, role: "example" },
    },
  },
  {
    local: { kind: "remove_origins", origin_ids: ["origin-1"] },
    room: { origin_ids: ["origin-1"] },
  },
  {
    local: { kind: "add_card", card: { ...document.cards[0]!, id: "card-3" } },
    room: { card: { ...document.cards[0]!, id: "card-3" } },
  },
  {
    local: {
      kind: "move_cards",
      positions: [{ card_id: "card-1", x: 8, y: 9 }],
    },
    room: { positions: [{ card_id: "card-1", x: 8, y: 9 }] },
  },
  {
    local: { kind: "remove_cards", card_ids: ["card-1"] },
    room: { card_ids: ["card-1"] },
  },
  {
    local: {
      kind: "upsert_binding",
      binding: { ...document.bindings[0]!, effects: ["highlight"] },
    },
    room: {
      binding: { ...document.bindings[0]!, effects: ["highlight"] },
      expected_binding: document.bindings[0],
    },
  },
  {
    local: { kind: "remove_bindings", binding_ids: ["card-binding-1"] },
    room: { binding_ids: ["card-binding-1"] },
  },
  {
    local: {
      kind: "add_note",
      note: { ...document.notes[0]!, id: "annotation-2" },
    },
    room: { note: { ...document.notes[0]!, id: "annotation-2" } },
  },
  {
    local: {
      kind: "update_note",
      note_id: "annotation-1",
      update: { text: "Dates are fine" },
    },
    room: {
      note_id: "annotation-1",
      patch: { text: "Dates are fine" },
      expected: { text: "Check the dates" },
    },
  },
  {
    local: {
      kind: "move_notes",
      positions: [{ note_id: "annotation-1", x: 8, y: 9 }],
    },
    room: { positions: [{ note_id: "annotation-1", x: 8, y: 9 }] },
  },
  {
    local: { kind: "remove_notes", note_ids: ["annotation-1"] },
    room: { note_ids: ["annotation-1"] },
  },
  {
    local: { kind: "remove_view", view_id: "view-1" },
    room: { view_id: "view-1" },
  },
];

/** The same commands under the name the room knows them by. */
const renamedEdits: readonly {
  readonly local: GraphCommand;
  readonly room: RoomProjectCommand;
}[] = [
  {
    local: {
      kind: "reorder_input_plug",
      node_id: "inside",
      port: "rows",
      plug_id: "plug-2",
      to_index: 0,
    },
    room: {
      kind: "set_node_input_plugs",
      node_id: "inside",
      input_plugs: [
        { id: "plug-2", port: "rows" },
        { id: "plug-1", port: "rows" },
      ],
      expected_plug_ids: ["plug-1", "plug-2"],
    },
  },
  {
    local: {
      kind: "bind_artifact_type",
      node_id: "inside",
      variable: "T",
      artifact_type: { id: "scalar.text", schema_version: 1 },
    },
    room: {
      kind: "set_node_artifact_type_binding",
      node_id: "inside",
      binding: {
        variable: "T",
        artifact_type: { id: "scalar.text", schema_version: 1 },
      },
      expected_binding: { variable: "T", artifact_type: TABLE },
    },
  },
  {
    local: {
      kind: "reset_artifact_type_binding",
      node_id: "inside",
      variable: "T",
    },
    room: {
      kind: "clear_node_artifact_type_binding",
      node_id: "inside",
      variable: "T",
      expected_binding: { variable: "T", artifact_type: TABLE },
    },
  },
];

const cases = [
  ...edits.map(({ local, room }) => ({
    local,
    room: { kind: local.kind, ...room } as RoomProjectCommand,
  })),
  ...renamedEdits,
];

describe("room command bridge", () => {
  it("round-trips a collection move across a gap without rebinding its sources", () => {
    const input_plugs = ["library", "gap", "wired", "spare"].map((id) => ({
      id,
      port: "items",
    }));
    const before = {
      ...canvas,
      nodes: [
        {
          ...canvas.nodes[0]!,
          operator_id: "sequence.collect",
          operator_version: 1,
          input_plugs,
        },
        canvas.nodes[1]!,
      ],
      edges: [
        {
          ...canvas.edges[0]!,
          to_port: "items",
          to_plug: "wired",
          conversion_path: [{ id: "convert", version: 1 }],
        },
      ],
      origins: [
        { ...canvas.origins[0]!, to_port: "items", to_plug: "library" },
      ],
    };
    const authored = authoredGraphDocument({
      name: head.name,
      document: before,
    });

    const sent = toRoomGraphCommand(
      {
        kind: "reorder_input_plug",
        node_id: "inside",
        port: "items",
        plug_id: "library",
        to_index: 2,
      },
      authored,
    );

    expect(sent).toMatchObject({
      kind: "set_node_input_plugs",
      expected_plug_ids: ["library", "gap", "wired", "spare"],
    });

    const next = applyRoomCommandsToHead(
      { ...head, document: before },
      [sent!],
      4,
    );

    expect(next.document.nodes[0]?.input_plugs.map((plug) => plug.id)).toEqual([
      "gap",
      "wired",
      "library",
      "spare",
    ]);
    expect(next.document.edges).toEqual(authored.edges);
    expect(next.document.origins).toEqual(authored.origins);
  });

  it("round-trips an interleaved port move with the complete original plug order", () => {
    const first = { id: "plug-1", port: "rows" };
    const second = { id: "plug-2", port: "rows" };
    const left = { id: "left", port: "labels" };
    const right = { id: "right", port: "labels" };
    const before = {
      ...canvas,
      nodes: [
        { ...canvas.nodes[0]!, input_plugs: [left, first, right, second] },
        canvas.nodes[1]!,
      ],
    };
    const authored = authoredGraphDocument({
      name: head.name,
      document: before,
    });

    const sent = toRoomGraphCommand(
      {
        kind: "reorder_input_plug",
        node_id: "inside",
        port: "rows",
        plug_id: "plug-2",
        to_index: 0,
      },
      authored,
    );

    expect(sent).toEqual({
      kind: "set_node_input_plugs",
      node_id: "inside",
      input_plugs: [left, second, right, first],
      expected_plug_ids: ["left", "plug-1", "right", "plug-2"],
    });

    const next = applyRoomCommandsToHead(
      { ...head, document: before },
      [sent!],
      4,
    );

    expect(next.document.nodes[0]?.input_plugs).toEqual([
      left,
      second,
      right,
      first,
    ]);
    expect(next.document.edges[0]?.to_plug).toBe("plug-1");
  });

  it.each(cases)(
    "says $local.kind to the room with what it replaces",
    ({ local, room }) => {
      const sent = toRoomGraphCommand(local, document);

      expect(sent).toEqual(room);
    },
  );

  it.each(cases)(
    "gives the head the canvas a local $local.kind gave its sender",
    ({ local, room }) => {
      const { name, ...edited } = applyGraphCommandNormalized(document, local);

      const next = applyRoomCommandsToHead(head, [room], 4);

      expect(next).toEqual({
        ...head,
        name,
        document: { schema_version: 8, ...edited },
        collaboration_sequence: 4,
      });
    },
  );

  it.each<{ what: string; command: GraphCommand }>([
    {
      what: "a missing Graph",
      command: { kind: "rename_graph", graph_id: "gone", name: "Next" },
    },
    {
      what: "a missing member",
      command: {
        kind: "assign_to_graph",
        graph_id: "reports",
        members: [{ kind: "node", id: "gone" }],
      },
    },
    {
      what: "a missing step",
      command: { kind: "refresh_node", node_id: "gone" },
    },
    {
      what: "a missing wire",
      command: { kind: "update_edge", edge_id: "gone", update: {} },
    },
    { what: "no items", command: { kind: "remove_nodes", node_ids: [] } },
  ])("says nothing about $what", ({ command }) => {
    const sent = toRoomGraphCommand(command, document);

    expect(sent).toBeNull();
  });

  it("unsets a cleared config field instead of sending a value JSON drops", () => {
    const sent = toRoomGraphCommand(
      {
        kind: "update_node_configuration",
        node_id: "inside",
        field: "threshold",
        value: undefined,
      },
      document,
    );

    // The frame keeps every key it names: a missing `value` fails the server's
    // model and used to close the room with protocol_error.
    expect(JSON.parse(JSON.stringify(sent))).toEqual({
      kind: "update_node_configuration_and_input_plugs",
      node_id: "inside",
      config: { keep: "yes" },
      input_plugs: [
        { id: "plug-1", port: "rows" },
        { id: "plug-2", port: "rows" },
      ],
      expected_config: { threshold: 1, keep: "yes" },
      expected_plug_ids: ["plug-1", "plug-2"],
    });
  });

  it("sends a card's change with the fields it replaces and no others", () => {
    const sent = toRoomGraphCommand(
      {
        kind: "update_card",
        card_id: "card-1",
        update: { title: " Sheet 27 " },
      },
      document,
    );

    expect(sent).toEqual({
      kind: "update_card",
      card_id: "card-1",
      patch: { title: "Sheet 27" },
      expected: { title: document.cards[0]!.title },
    });
  });

  it("keeps the canvas's own fields off the wire", () => {
    const node = {
      ...newNode,
      position: { x: 80, y: 120, selected: true },
      selected: true,
      onClick: () => undefined,
    };

    const sent = toRoomGraphCommand({ kind: "add_node", node }, document);

    expect(sent).toStrictEqual({ kind: "add_node", node: newNode });
  });

  it("copies a step, so editing it later does not change what was sent", () => {
    const node = { ...newNode, config: { nested: { threshold: 3 } } };
    const sent = toRoomGraphCommand({ kind: "add_node", node }, document);

    node.config.nested.threshold = 99;

    expect(sent).toMatchObject({
      node: { config: { nested: { threshold: 3 } } },
    });
  });

  it("replaces the whole canvas and leaves the Project its name", () => {
    const replacement: CanvasDocument = {
      ...canvas,
      graphs: [],
      nodes: [newNode].map((node) => ({ ...node, graph_id: null })),
      edges: [],
      origins: [],
      cards: [],
      bindings: [],
      notes: [],
    };

    const sent = toRoomReplaceCanvasCommand({
      name: "Imported",
      document: replacement,
    });
    const next = applyRoomCommandsToHead(head, [sent], 8);

    expect(sent).toEqual({ kind: "replace_canvas", document: replacement });
    expect(next.name).toBe("Archive");
    expect(next.document).toEqual(replacement);
  });

  it("puts a step where the server placed it", () => {
    const accepted: RoomProjectCommand = {
      kind: "add_node",
      node: { ...newNode, position: { x: 640, y: 480 } },
    };

    const local = toLocalGraphCommand(accepted, "Archive");

    expect(local).toEqual({
      kind: "add_node",
      node: { ...newNode, position: { x: 640, y: 480 } },
    });
  });

  it("folds a batch in order and advances one sequence for all of it", () => {
    const next = applyRoomCommandsToHead(
      head,
      [
        {
          kind: "create_graph",
          graph_id: "maps",
          name: "Maps",
          color: "#475569",
          empty_position: { x: 0, y: 0 },
          member_assignments: [],
        },
        { kind: "add_node", node: { ...newNode, graph_id: "maps" } },
        toRoomRenameGraphCommand("maps", "Atlas", "Maps"),
        toRoomRenameProjectCommand("Atlases", "Archive"),
      ],
      9,
    );

    expect(next.collaboration_sequence).toBe(9);
    expect(next.name).toBe("Atlases");
    expect(next.document.graphs.at(-1)).toEqual({
      id: "maps",
      name: "Atlas",
      color: "#475569",
      empty_position: { x: 0, y: 0 },
    });
    expect(next.document.nodes.at(-1)).toMatchObject({
      id: "copy",
      graph_id: "maps",
    });
    expect(next.document.nodes.slice(0, 2)).toMatchObject(canvas.nodes);
  });

  it("refuses a batch that does not fit the head", () => {
    const fold = () =>
      applyRoomCommandsToHead(
        head,
        [toRoomRenameGraphCommand("gone", "Ghost", "Whatever")],
        4,
      );

    expect(fold).toThrow();
  });

  it("refuses a command kind it does not know", () => {
    const unknown = { kind: "fold_graph" } as unknown as RoomProjectCommand;

    const map = () => toLocalGraphCommand(unknown, "Archive");

    expect(map).toThrow("fold_graph");
  });
});
