import type {
  CanvasCardPatch,
  CanvasDocument,
  CanvasNotePatch,
  CollaborativeHead,
  GraphMemberAssignment,
  ProjectCommand,
} from "@/lib/api";

import {
  applyGraphCommandNormalized,
  authoredGraphDocument,
  createCanvasDraft,
  projectCanvasBinding,
  projectCanvasCard,
  projectCanvasEdge,
  projectCanvasGraph,
  projectCanvasNode,
  projectCanvasNote,
  projectCanvasOrigin,
  type AuthoredGraphDocument,
  type AuthoredGraphNode,
  type CanvasDraft,
  type GraphCommand,
} from "../authoring/graph-document";
import {
  graphMemberIds,
  type CanvasMemberRef,
} from "../authoring/graph-frames";

/** One Project command batch entry, as the room carries it. */
export type RoomProjectCommand = ProjectCommand;

type Identified = { readonly id: string };

function findById<Item extends Identified>(
  items: readonly Item[],
  id: string,
): Item | undefined {
  return items.find((item) => item.id === id);
}

/** The document as the server stores it, without the Project's name. */
function canvasOf(document: AuthoredGraphDocument): CanvasDocument {
  return createCanvasDraft(document).document;
}

/**
 * Replace the whole canvas: an import, or a draft the room must take as it is.
 * It overwrites whatever else changed, so the server takes it only at the exact
 * sequence this client has read. Every other edit has a command of its own.
 */
export function toRoomReplaceCanvasCommand(
  draft: CanvasDraft,
): RoomProjectCommand {
  return {
    kind: "replace_canvas",
    document: canvasOf(authoredGraphDocument(draft)),
  };
}

/** Rename one Graph of the Project. */
export function toRoomRenameGraphCommand(
  graphId: string,
  name: string,
  expectedName: string,
): RoomProjectCommand {
  return {
    kind: "rename_graph",
    graph_id: graphId,
    name,
    expected_name: expectedName,
  };
}

/** Rename the Project. Its name is what a person opens from the browser. */
export function toRoomRenameProjectCommand(
  name: string,
  expectedName: string,
): RoomProjectCommand {
  return { kind: "rename_project", name, expected_name: expectedName };
}

/** Each member with the Graph it stands in now; null when one is missing. */
function memberAssignments(
  document: AuthoredGraphDocument,
  members: readonly CanvasMemberRef[],
): GraphMemberAssignment[] | null {
  const items = {
    node: document.nodes,
    card: document.cards,
    note: document.notes,
  };
  const assignments: GraphMemberAssignment[] = [];
  for (const { kind, id } of members) {
    const item = findById<Identified & { graph_id?: string | null }>(
      items[kind],
      id,
    );
    if (!item) return null;
    assignments.push({ kind, id, expected_graph_id: item.graph_id ?? null });
  }
  return assignments;
}

/**
 * A patch and what it replaces, naming the same fields. A field the patch
 * leaves out is neither compared nor changed.
 */
function patchWithExpected<Patch extends object>(
  before: Required<Patch>,
  after: Required<Patch>,
  update: Patch,
): { patch: Patch; expected: Patch } | null {
  const patch: Partial<Patch> = {};
  const expected: Partial<Patch> = {};
  let named = false;
  for (const field of Object.keys(update) as (keyof Patch)[]) {
    if (update[field] === undefined) continue;
    named = true;
    patch[field] = after[field];
    expected[field] = before[field];
  }
  return named ? { patch: patch as Patch, expected: expected as Patch } : null;
}

function plugIds(node: AuthoredGraphNode): string[] {
  return node.input_plugs.map((plug) => plug.id);
}

/**
 * Map a local authoring command to the Project command that carries it.
 *
 * `document` is the canvas right before this command: the server compares what
 * an edit replaces with what its sender saw. Null means the command has nothing
 * to say to the room, because what it edits is not on that canvas.
 */
export function toRoomGraphCommand(
  command: GraphCommand,
  document: AuthoredGraphDocument,
): RoomProjectCommand | null {
  switch (command.kind) {
    case "rename_project":
      return toRoomRenameProjectCommand(command.name, document.name.trim());
    case "replace_document":
      return {
        kind: "replace_canvas",
        document: canvasOf(command.document),
      };

    // Graphs
    case "create_graph": {
      const assignments = memberAssignments(document, command.members);
      if (!assignments) return null;
      const graph = projectCanvasGraph(command.graph);
      return {
        kind: "create_graph",
        graph_id: graph.id,
        name: graph.name,
        color: graph.color,
        empty_position: graph.empty_position ?? null,
        member_assignments: assignments,
      };
    }
    case "rename_graph": {
      const graph = findById(document.graphs, command.graph_id);
      if (!graph) return null;
      return toRoomRenameGraphCommand(graph.id, command.name, graph.name);
    }
    case "update_graph_style": {
      const graph = findById(document.graphs, command.graph_id);
      if (!graph) return null;
      return {
        kind: "update_graph_style",
        graph_id: graph.id,
        color: command.color,
        expected_color: graph.color,
      };
    }
    case "move_empty_graph":
      return {
        kind: "move_empty_graph",
        graph_id: command.graph_id,
        position: { x: command.position.x, y: command.position.y },
      };
    case "assign_to_graph": {
      const assignments = memberAssignments(document, command.members);
      if (!assignments?.length) return null;
      return {
        kind: "assign_to_graph",
        graph_id: command.graph_id,
        assignments,
      };
    }
    case "dissolve_graph":
    case "remove_graph":
      if (!findById(document.graphs, command.graph_id)) return null;
      return {
        kind: command.kind,
        graph_id: command.graph_id,
        expected_member_ids: graphMemberIds(document, command.graph_id),
      };

    // Steps
    case "add_node":
      return { kind: "add_node", node: projectCanvasNode(command.node) };
    case "duplicate_nodes":
      if (command.duplicates.length === 0) return null;
      return {
        kind: "duplicate_nodes",
        duplicates: command.duplicates.map(({ source_node_id, node }) => ({
          source_node_id,
          node: projectCanvasNode(node),
        })),
      };
    case "remove_nodes":
      if (command.node_ids.length === 0) return null;
      return { kind: "remove_nodes", node_ids: [...command.node_ids] };
    case "move_nodes":
      if (command.positions.length === 0) return null;
      return {
        kind: "move_nodes",
        positions: command.positions.map(({ node_id, x, y }) => ({
          node_id,
          x,
          y,
        })),
      };
    case "update_node_configuration": {
      const node = findById(document.nodes, command.node_id);
      if (!node) return null;
      if (command.value === undefined) {
        // A cleared field is unset, not null: JSON drops an undefined `value`,
        // and the server refuses a configuration update without one. Unsetting
        // is a whole-config replacement that leaves the key out, which is what
        // the local document holds once the key is undefined.
        const current = node.config ?? {};
        const config = { ...current };
        delete config[command.field];
        return {
          kind: "update_node_configuration_and_input_plugs",
          node_id: node.id,
          config,
          input_plugs: [...node.input_plugs],
          expected_config: { ...current },
          expected_plug_ids: plugIds(node),
        };
      }
      return {
        kind: "update_node_configuration",
        node_id: node.id,
        field: command.field,
        value: command.value,
        expected_value: node.config?.[command.field] ?? null,
      };
    }
    case "update_node_layout": {
      const node = findById(document.nodes, command.node_id);
      if (!node) return null;
      return {
        kind: "update_node_layout",
        node_id: node.id,
        layout: command.layout ?? null,
        expected_layout: node.layout ?? null,
      };
    }
    case "add_input_plug":
    case "remove_input_plug":
    case "reorder_input_plug":
    case "set_input_plugs": {
      const node = findById(document.nodes, command.node_id);
      if (!node) return null;
      const next = findById(
        applyGraphCommandNormalized(document, command).nodes,
        node.id,
      );
      if (!next) return null;
      return {
        kind: "set_node_input_plugs",
        node_id: node.id,
        input_plugs: [...next.input_plugs],
        expected_plug_ids: plugIds(node),
      };
    }
    case "update_node_configuration_and_input_plugs": {
      const node = findById(document.nodes, command.node_id);
      if (!node) return null;
      return {
        kind: "update_node_configuration_and_input_plugs",
        node_id: node.id,
        config: { ...command.config },
        input_plugs: [...command.input_plugs],
        expected_config: { ...node.config },
        expected_plug_ids: plugIds(node),
      };
    }
    case "bind_artifact_type": {
      const node = findById(document.nodes, command.node_id);
      if (!node) return null;
      return {
        kind: "set_node_artifact_type_binding",
        node_id: node.id,
        binding: {
          variable: command.variable,
          artifact_type: command.artifact_type,
        },
        expected_binding:
          node.artifact_type_bindings.find(
            (binding) => binding.variable === command.variable,
          ) ?? null,
      };
    }
    case "reset_artifact_type_binding": {
      const current = findById(
        document.nodes,
        command.node_id,
      )?.artifact_type_bindings.find(
        (binding) => binding.variable === command.variable,
      );
      if (!current) return null;
      return {
        kind: "clear_node_artifact_type_binding",
        node_id: command.node_id,
        variable: command.variable,
        expected_binding: current,
      };
    }
    case "refresh_node": {
      const node = findById(document.nodes, command.node_id);
      if (!node) return null;
      return {
        kind: "refresh_node",
        node_id: node.id,
        expected_generation: node.refresh_generation,
      };
    }

    // Wires and values
    case "add_edge":
      return { kind: "add_edge", edge: projectCanvasEdge(command.edge) };
    case "update_edge": {
      const edge = findById(document.edges, command.edge_id);
      if (!edge) return null;
      return {
        kind: "update_edge",
        expected_edge: projectCanvasEdge(edge),
        edge: projectCanvasEdge({ ...edge, ...command.update }),
      };
    }
    case "remove_edges":
      if (command.edge_ids.length === 0) return null;
      return { kind: "remove_edges", edge_ids: [...command.edge_ids] };
    case "add_origin":
      return {
        kind: "add_origin",
        origin: projectCanvasOrigin(command.origin),
      };
    case "update_origin": {
      const origin = findById(document.origins, command.origin_id);
      if (!origin) return null;
      return {
        kind: "update_origin",
        expected_origin: projectCanvasOrigin(origin),
        origin: projectCanvasOrigin({ ...origin, ...command.update }),
      };
    }
    case "remove_origins":
      if (command.origin_ids.length === 0) return null;
      return { kind: "remove_origins", origin_ids: [...command.origin_ids] };

    // Cards, notes, selection links and Views
    case "add_card":
      return { kind: "add_card", card: projectCanvasCard(command.card) };
    case "update_card": {
      const card = findById(document.cards, command.card_id);
      if (!card) return null;
      const change = patchWithExpected<CanvasCardPatch>(
        projectCanvasCard(card) as Required<CanvasCardPatch>,
        projectCanvasCard({
          ...card,
          ...command.update,
        }) as Required<CanvasCardPatch>,
        command.update,
      );
      return change && { kind: "update_card", card_id: card.id, ...change };
    }
    case "move_cards":
      if (command.positions.length === 0) return null;
      return {
        kind: "move_cards",
        positions: command.positions.map(({ card_id, x, y }) => ({
          card_id,
          x,
          y,
        })),
      };
    case "remove_cards":
      if (command.card_ids.length === 0) return null;
      return { kind: "remove_cards", card_ids: [...command.card_ids] };
    case "upsert_binding": {
      const current = findById(document.bindings, command.binding.id);
      return {
        kind: "upsert_binding",
        binding: projectCanvasBinding(command.binding),
        expected_binding: current ? projectCanvasBinding(current) : null,
      };
    }
    case "remove_bindings":
      if (command.binding_ids.length === 0) return null;
      return { kind: "remove_bindings", binding_ids: [...command.binding_ids] };
    case "add_note":
      return { kind: "add_note", note: projectCanvasNote(command.note) };
    case "update_note": {
      const note = findById(document.notes, command.note_id);
      if (!note) return null;
      const change = patchWithExpected<CanvasNotePatch>(
        projectCanvasNote(note) as Required<CanvasNotePatch>,
        projectCanvasNote({
          ...note,
          ...command.update,
        }) as Required<CanvasNotePatch>,
        command.update,
      );
      return change && { kind: "update_note", note_id: note.id, ...change };
    }
    case "move_notes":
      if (command.positions.length === 0) return null;
      return {
        kind: "move_notes",
        positions: command.positions.map(({ note_id, x, y }) => ({
          note_id,
          x,
          y,
        })),
      };
    case "remove_notes":
      if (command.note_ids.length === 0) return null;
      return { kind: "remove_notes", note_ids: [...command.note_ids] };
    case "upsert_view":
      return {
        kind: "upsert_view",
        view: command.view,
        expected_view: findById(document.views, command.view.id) ?? null,
      };
    case "remove_view":
      return { kind: "remove_view", view_id: command.view_id };
  }
}

/** Where an item lands when the server did not say; it always says. */
const NOWHERE = { x: 0, y: 0 };

/**
 * Map an accepted Project command onto the local authoring vocabulary.
 *
 * An accepted command carries every place the server chose, so it applies here
 * without asking for the whole head. A kind this client does not know throws:
 * only a fresh head can tell what it did. `projectName` is the name that stays
 * when the canvas is replaced under it.
 */
export function toLocalGraphCommand(
  command: RoomProjectCommand,
  projectName: string,
): GraphCommand {
  switch (command.kind) {
    case "rename_project":
      return { kind: "rename_project", name: command.name };
    case "replace_canvas":
      return {
        kind: "replace_document",
        document: authoredGraphDocument({
          name: projectName,
          document: command.document,
        }),
      };

    // Graphs
    case "create_graph":
      return {
        kind: "create_graph",
        graph: {
          id: command.graph_id,
          name: command.name,
          color: command.color,
          empty_position: command.empty_position ?? null,
        },
        members: (command.member_assignments ?? []).map(({ kind, id }) => ({
          kind,
          id,
        })),
      };
    case "rename_graph":
      return {
        kind: "rename_graph",
        graph_id: command.graph_id,
        name: command.name,
      };
    case "update_graph_style":
      return {
        kind: "update_graph_style",
        graph_id: command.graph_id,
        color: command.color,
      };
    case "move_empty_graph":
      return {
        kind: "move_empty_graph",
        graph_id: command.graph_id,
        position: command.position,
      };
    case "assign_to_graph":
      return {
        kind: "assign_to_graph",
        graph_id: command.graph_id,
        members: command.assignments.map(({ kind, id }) => ({ kind, id })),
      };
    case "dissolve_graph":
    case "remove_graph":
      return { kind: command.kind, graph_id: command.graph_id };

    // Steps
    case "add_node":
      return { kind: "add_node", node: placedNode(command.node) };
    case "duplicate_nodes":
      return {
        kind: "duplicate_nodes",
        duplicates: command.duplicates.map(({ source_node_id, node }) => ({
          source_node_id,
          node: placedNode(node),
        })),
      };
    case "remove_nodes":
      return { kind: "remove_nodes", node_ids: command.node_ids };
    case "move_nodes":
      return { kind: "move_nodes", positions: command.positions };
    case "update_node_configuration":
      return {
        kind: "update_node_configuration",
        node_id: command.node_id,
        field: command.field,
        value: command.value,
      };
    case "update_node_layout":
      return {
        kind: "update_node_layout",
        node_id: command.node_id,
        layout: command.layout,
      };
    case "set_node_input_plugs":
      return {
        kind: "set_input_plugs",
        node_id: command.node_id,
        input_plugs: command.input_plugs,
      };
    case "update_node_configuration_and_input_plugs":
      return {
        kind: "update_node_configuration_and_input_plugs",
        node_id: command.node_id,
        config: command.config,
        input_plugs: command.input_plugs,
      };
    case "set_node_artifact_type_binding":
      return {
        kind: "bind_artifact_type",
        node_id: command.node_id,
        variable: command.binding.variable,
        artifact_type: command.binding.artifact_type,
      };
    case "clear_node_artifact_type_binding":
      return {
        kind: "reset_artifact_type_binding",
        node_id: command.node_id,
        variable: command.variable,
      };
    case "refresh_node":
      return { kind: "refresh_node", node_id: command.node_id };

    // Wires and values
    case "add_edge":
      return { kind: "add_edge", edge: projectCanvasEdge(command.edge) };
    case "update_edge": {
      const { id, ...update } = projectCanvasEdge(command.edge);
      return { kind: "update_edge", edge_id: id, update };
    }
    case "remove_edges":
      return { kind: "remove_edges", edge_ids: command.edge_ids };
    case "add_origin":
      return {
        kind: "add_origin",
        origin: projectCanvasOrigin(command.origin),
      };
    case "update_origin": {
      const { id, ...update } = projectCanvasOrigin(command.origin);
      return { kind: "update_origin", origin_id: id, update };
    }
    case "remove_origins":
      return { kind: "remove_origins", origin_ids: command.origin_ids };

    // Cards, notes, selection links and Views
    case "add_card":
      return {
        kind: "add_card",
        card: projectCanvasCard({
          ...command.card,
          position: command.card.position ?? NOWHERE,
        }),
      };
    case "update_card":
      return {
        kind: "update_card",
        card_id: command.card_id,
        update: command.patch,
      };
    case "move_cards":
      return { kind: "move_cards", positions: command.positions };
    case "remove_cards":
      return { kind: "remove_cards", card_ids: command.card_ids };
    case "upsert_binding":
      return { kind: "upsert_binding", binding: command.binding };
    case "remove_bindings":
      return { kind: "remove_bindings", binding_ids: command.binding_ids };
    case "add_note":
      return { kind: "add_note", note: projectCanvasNote(command.note) };
    case "update_note": {
      // A note cannot go without its text, layout or color, so none is null.
      const { layout, text, color } = command.patch;
      return {
        kind: "update_note",
        note_id: command.note_id,
        update: {
          ...(layout ? { layout } : {}),
          ...(typeof text === "string" ? { text } : {}),
          ...(color ? { color } : {}),
        },
      };
    }
    case "move_notes":
      return { kind: "move_notes", positions: command.positions };
    case "remove_notes":
      return { kind: "remove_notes", note_ids: command.note_ids };
    case "upsert_view":
      return { kind: "upsert_view", view: command.view };
    case "remove_view":
      return { kind: "remove_view", view_id: command.view_id };
    default: {
      const unknown: never = command;
      throw new Error(
        `The room accepted a command this client does not know: ${(unknown as { kind?: unknown }).kind}`,
      );
    }
  }
}

function placedNode(
  node: Extract<RoomProjectCommand, { kind: "add_node" }>["node"],
): AuthoredGraphNode {
  return projectCanvasNode({
    ...node,
    config: node.config ?? {},
    position: node.position ?? NOWHERE,
  });
}

/**
 * Replay an accepted command batch onto the confirmed head.
 *
 * A batch is one unit: the head advances by one sequence for the whole of it.
 * Throws when a command does not fit the head this client holds, which the
 * caller answers with a fresh one.
 */
export function applyRoomCommandsToHead(
  head: CollaborativeHead,
  commands: readonly RoomProjectCommand[],
  sequence: number,
): CollaborativeHead {
  let canvas = authoredGraphDocument({
    name: head.name,
    document: head.document,
  });
  for (const command of commands)
    canvas = applyGraphCommandNormalized(
      canvas,
      toLocalGraphCommand(command, canvas.name),
    );
  const { name, ...document } = canvas;
  return {
    ...head,
    name,
    document: { schema_version: 8, ...document },
    collaboration_sequence: sequence,
  };
}
