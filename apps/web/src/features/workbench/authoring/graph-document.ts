import type {
  CanvasBinding,
  CanvasCard,
  CanvasDocument,
  CanvasEdge,
  CanvasGraph,
  CanvasNode,
  CanvasNote,
  CanvasOrigin,
  CanvasPoint,
  ProjectView,
} from "@/lib/api";

import { pruneViews } from "../artifacts/saved-views";
import {
  framesAfterEdit,
  graphMembers,
  type CanvasMemberRef,
} from "./graph-frames";

/** The Project's name beside its canvas: what a save sends and a file holds. */
export interface CanvasDraft {
  readonly name: string;
  readonly document: CanvasDocument;
}

/**
 * The durable, authored part of a Project: its name and everything on its one
 * canvas (ADR 0041).
 *
 * This type deliberately contains no React objects, callbacks, selection,
 * viewport state, execution state, or secret values. It is the client-side
 * document the room's commands are read from and applied to.
 */
export interface AuthoredGraphDocument {
  /** The Project's name. A Graph's name is on its entry in `graphs`. */
  readonly name: string;
  readonly graphs: readonly CanvasGraph[];
  readonly nodes: readonly CanvasNode[];
  readonly edges: readonly CanvasEdge[];
  readonly origins: readonly CanvasOrigin[];
  readonly cards: readonly CanvasCard[];
  readonly bindings: readonly CanvasBinding[];
  readonly notes: readonly CanvasNote[];
  readonly views: readonly ProjectView[];
}

export type AuthoredGraphNode = CanvasNode;
export type AuthoredGraphEdge = CanvasEdge;
export type AuthoredGraphOrigin = CanvasOrigin;

export type CanvasEdgeUpdate = Partial<Omit<CanvasEdge, "id">>;
export type CanvasOriginUpdate = Partial<Omit<CanvasOrigin, "id">>;
/** The fields one `update_card` changes. A field it leaves out stays. */
export type CanvasCardUpdate = Partial<
  Pick<CanvasCard, "layout" | "mode" | "title" | "source">
>;
/** The fields one `update_note` changes. A field it leaves out stays. */
export type CanvasNoteUpdate = Partial<
  Pick<CanvasNote, "layout" | "text" | "color">
>;

type InputPlug = CanvasNode["input_plugs"][number];
type ArtifactTypeBinding = CanvasNode["artifact_type_bindings"][number];

/**
 * One edit of the canvas. Commands name only what they change; the room bridge
 * adds what the server compares it against.
 */
export type GraphCommand =
  | { readonly kind: "rename_project"; readonly name: string }
  /** A new Graph, empty or around items that are already on the canvas. */
  | {
      readonly kind: "create_graph";
      readonly graph: CanvasGraph;
      readonly members: readonly CanvasMemberRef[];
    }
  | {
      readonly kind: "rename_graph";
      readonly graph_id: string;
      readonly name: string;
    }
  | {
      readonly kind: "update_graph_style";
      readonly graph_id: string;
      readonly color: string;
    }
  /** Only an empty frame has a place of its own; any other follows its members. */
  | {
      readonly kind: "move_empty_graph";
      readonly graph_id: string;
      readonly position: CanvasPoint;
    }
  /** Move items into a Graph, or out of every Graph with a null `graph_id`. */
  | {
      readonly kind: "assign_to_graph";
      readonly graph_id: string | null;
      readonly members: readonly CanvasMemberRef[];
    }
  /** Drop the frame and leave its members loose. */
  | { readonly kind: "dissolve_graph"; readonly graph_id: string }
  /** Drop the frame with everything in it. */
  | { readonly kind: "remove_graph"; readonly graph_id: string }
  | { readonly kind: "add_node"; readonly node: CanvasNode }
  /** Copies that keep the credentials of the step each was made from. */
  | {
      readonly kind: "duplicate_nodes";
      readonly duplicates: readonly {
        readonly source_node_id: string;
        readonly node: CanvasNode;
      }[];
    }
  | { readonly kind: "remove_nodes"; readonly node_ids: readonly string[] }
  | {
      readonly kind: "move_nodes";
      readonly positions: readonly {
        readonly node_id: string;
        readonly x: number;
        readonly y: number;
      }[];
    }
  | {
      readonly kind: "update_node_configuration";
      readonly node_id: string;
      readonly field: string;
      readonly value: unknown;
    }
  | {
      readonly kind: "update_node_layout";
      readonly node_id: string;
      readonly layout: CanvasNode["layout"];
    }
  | {
      readonly kind: "add_input_plug";
      readonly node_id: string;
      readonly plug: InputPlug;
    }
  | {
      readonly kind: "remove_input_plug";
      readonly node_id: string;
      readonly plug_id: string;
    }
  | {
      readonly kind: "reorder_input_plug";
      readonly node_id: string;
      readonly port: string;
      readonly plug_id: string;
      /** Final zero-based position among plugs on this port. */
      readonly to_index: number;
    }
  | {
      readonly kind: "set_input_plugs";
      readonly node_id: string;
      readonly input_plugs: readonly InputPlug[];
    }
  | {
      readonly kind: "update_node_configuration_and_input_plugs";
      readonly node_id: string;
      readonly config: Readonly<Record<string, unknown>>;
      readonly input_plugs: readonly InputPlug[];
    }
  | {
      readonly kind: "bind_artifact_type";
      readonly node_id: string;
      readonly variable: string;
      readonly artifact_type: ArtifactTypeBinding["artifact_type"];
    }
  | {
      readonly kind: "reset_artifact_type_binding";
      readonly node_id: string;
      readonly variable: string;
    }
  /** Ask for a fresh result although nothing about the step changed. */
  | { readonly kind: "refresh_node"; readonly node_id: string }
  | { readonly kind: "add_edge"; readonly edge: CanvasEdge }
  | {
      readonly kind: "update_edge";
      readonly edge_id: string;
      readonly update: CanvasEdgeUpdate;
    }
  | { readonly kind: "remove_edges"; readonly edge_ids: readonly string[] }
  | { readonly kind: "add_origin"; readonly origin: CanvasOrigin }
  | {
      readonly kind: "update_origin";
      readonly origin_id: string;
      readonly update: CanvasOriginUpdate;
    }
  | { readonly kind: "remove_origins"; readonly origin_ids: readonly string[] }
  | { readonly kind: "add_card"; readonly card: CanvasCard }
  | {
      readonly kind: "update_card";
      readonly card_id: string;
      readonly update: CanvasCardUpdate;
    }
  | {
      readonly kind: "move_cards";
      readonly positions: readonly {
        readonly card_id: string;
        readonly x: number;
        readonly y: number;
      }[];
    }
  | { readonly kind: "remove_cards"; readonly card_ids: readonly string[] }
  | { readonly kind: "upsert_binding"; readonly binding: CanvasBinding }
  | {
      readonly kind: "remove_bindings";
      readonly binding_ids: readonly string[];
    }
  | { readonly kind: "add_note"; readonly note: CanvasNote }
  | {
      readonly kind: "update_note";
      readonly note_id: string;
      readonly update: CanvasNoteUpdate;
    }
  | {
      readonly kind: "move_notes";
      readonly positions: readonly {
        readonly note_id: string;
        readonly x: number;
        readonly y: number;
      }[];
    }
  | { readonly kind: "remove_notes"; readonly note_ids: readonly string[] }
  | { readonly kind: "upsert_view"; readonly view: ProjectView }
  | { readonly kind: "remove_view"; readonly view_id: string }
  | {
      readonly kind: "replace_document";
      readonly document: AuthoredGraphDocument;
    };

export function emptyCanvasDocument(): CanvasDocument {
  return {
    schema_version: 8,
    graphs: [],
    nodes: [],
    edges: [],
    origins: [],
    cards: [],
    bindings: [],
    notes: [],
    views: [],
  };
}

export function authoredGraphDocument(
  draft: CanvasDraft,
): AuthoredGraphDocument {
  const { document } = draft;
  return {
    name: draft.name,
    graphs: document.graphs.map(projectCanvasGraph),
    nodes: document.nodes.map(projectCanvasNode),
    edges: document.edges.map(projectCanvasEdge),
    origins: document.origins.map(projectCanvasOrigin),
    cards: document.cards.map(projectCanvasCard),
    bindings: document.bindings.map(projectCanvasBinding),
    notes: document.notes.map(projectCanvasNote),
    views: structuredClone(document.views),
  };
}

export function createCanvasDraft(
  document: AuthoredGraphDocument,
): CanvasDraft {
  const { name, ...canvas } = authoredGraphDocument({
    name: document.name.trim(),
    document: { ...document, schema_version: 8 },
  });
  return { name, document: { schema_version: 8, ...canvas } };
}

// --- One value of each kind, with every optional field filled in ------------
// Written the way the server stores it: names and titles trimmed, colors in
// upper case. A value that only differs in spelling would read as an edit.

export function projectCanvasGraph(graph: CanvasGraph): CanvasGraph {
  return {
    id: graph.id,
    name: graph.name.trim(),
    color: graph.color.toUpperCase(),
    empty_position: projectPoint(graph.empty_position),
  };
}

export function projectCanvasNode(node: CanvasNode): CanvasNode {
  return {
    artifact_type_bindings: node.artifact_type_bindings.map(
      projectArtifactTypeBinding,
    ),
    config: structuredClone(node.config ?? {}),
    graph_id: node.graph_id ?? null,
    id: node.id,
    kind: node.kind,
    input_plugs: node.input_plugs.map(projectInputPlug),
    layout: projectNodeLayout(node.layout),
    operator_id: node.operator_id,
    operator_version: node.operator_version,
    position: { x: node.position.x, y: node.position.y },
    refresh_generation: node.refresh_generation,
  };
}

function projectPoint(
  point: CanvasPoint | null | undefined,
): CanvasPoint | null {
  return point ? { x: point.x, y: point.y } : null;
}

function projectNodeLayout(layout: CanvasNode["layout"]): CanvasNode["layout"] {
  if (!layout) return null;
  return {
    appendix_height: layout.appendix_height ?? null,
    body_height: layout.body_height ?? null,
    width: layout.width ?? null,
  };
}

function projectInputPlug(plug: InputPlug): InputPlug {
  return { id: plug.id, port: plug.port };
}

function projectArtifactTypeBinding(
  binding: ArtifactTypeBinding,
): ArtifactTypeBinding {
  return {
    variable: binding.variable,
    artifact_type: {
      id: binding.artifact_type.id,
      schema_version: binding.artifact_type.schema_version,
    },
  };
}

export function projectCanvasEdge(edge: CanvasEdge): CanvasEdge {
  return {
    collection_mode: edge.collection_mode,
    conversion_path: edge.conversion_path.map(({ id, version }) => ({
      id,
      version,
    })),
    enabled: edge.enabled,
    from_node: edge.from_node,
    from_port: edge.from_port,
    id: edge.id,
    projection: edge.projection ? { path: [...edge.projection.path] } : null,
    route_offset: projectPoint(edge.route_offset),
    to_node: edge.to_node,
    to_plug: edge.to_plug ?? null,
    to_port: edge.to_port,
  };
}

export function projectCanvasOrigin(origin: CanvasOrigin): CanvasOrigin {
  return {
    conversion_path: origin.conversion_path.map(({ id, version }) => ({
      id,
      version,
    })),
    id: origin.id,
    role: origin.role,
    source_card_ids: origin.source_card_ids
      ? [...origin.source_card_ids]
      : null,
    to_node: origin.to_node,
    to_plug: origin.to_plug ?? null,
    to_port: origin.to_port,
    value: structuredClone(origin.value),
    collection_mode: origin.collection_mode,
  };
}

export function projectCanvasCard(card: CanvasCard): CanvasCard {
  return {
    id: card.id,
    graph_id: card.graph_id ?? null,
    position: { x: card.position.x, y: card.position.y },
    layout: card.layout ? structuredClone(card.layout) : null,
    mode: card.mode ?? null,
    title: card.title?.trim() || null,
    source: projectCardSource(card.source),
  };
}

function projectCardSource(source: CanvasCard["source"]): CanvasCard["source"] {
  if (!source) return null;
  if (source.kind === "artifact")
    return {
      kind: "artifact",
      artifact_ref: structuredClone(source.artifact_ref),
    };
  return {
    kind: "output",
    node_id: source.node_id,
    port: source.port,
    projection: source.projection
      ? { path: [...source.projection.path] }
      : null,
    route_offset: projectPoint(source.route_offset),
  };
}

export function projectCanvasBinding(binding: CanvasBinding): CanvasBinding {
  return {
    id: binding.id,
    source_card_id: binding.source_card_id,
    target_card_id: binding.target_card_id,
    mappings: binding.mappings.map((mapping) => ({
      source_field: mapping.source_field,
      target_field: mapping.target_field,
    })),
    effects: [...binding.effects],
    empty_selection: binding.empty_selection,
  };
}

export function projectCanvasNote(note: CanvasNote): CanvasNote {
  return {
    id: note.id,
    graph_id: note.graph_id ?? null,
    position: { x: note.position.x, y: note.position.y },
    layout: { width: note.layout.width, height: note.layout.height },
    text: note.text,
    color: note.color.toUpperCase(),
  };
}

// --- What an edit makes stale -----------------------------------------------

function executionDescendants(
  document: AuthoredGraphDocument,
  roots: readonly string[],
): Set<string> {
  const knownNodeIds = new Set(document.nodes.map((node) => node.id));
  const invalidated = new Set(
    roots.filter((nodeId) => knownNodeIds.has(nodeId)),
  );
  const pending = [...invalidated];
  while (pending.length) {
    const sourceNodeId = pending.shift();
    if (!sourceNodeId) continue;
    for (const edge of document.edges) {
      if (
        edge.enabled === false ||
        edge.from_node !== sourceNodeId ||
        invalidated.has(edge.to_node) ||
        !knownNodeIds.has(edge.to_node)
      ) {
        continue;
      }
      invalidated.add(edge.to_node);
      pending.push(edge.to_node);
    }
  }
  return invalidated;
}

function readersOfRemovedNodes(
  document: AuthoredGraphDocument,
  nodeIds: readonly string[],
): Set<string> {
  const removed = new Set(nodeIds);
  return executionDescendants(
    document,
    document.edges
      .filter((edge) => removed.has(edge.from_node))
      .map((edge) => edge.to_node),
  );
}

function inputPlugMove(
  document: AuthoredGraphDocument,
  command: Extract<GraphCommand, { kind: "reorder_input_plug" }>,
) {
  const node = itemOrThrow(document.nodes, command.node_id, "node");
  const positions: number[] = [];
  const plugs: InputPlug[] = [];
  for (const [index, plug] of node.input_plugs.entries()) {
    if (plug.port !== command.port) continue;
    positions.push(index);
    plugs.push(plug);
  }
  const from = plugs.findIndex((plug) => plug.id === command.plug_id);
  if (from === -1) {
    throw new Error(
      `Graph command targets missing input plug ${command.plug_id}`,
    );
  }
  const to = Math.max(0, Math.min(command.to_index, plugs.length - 1));
  return from === to ? null : { positions, plugs, from, to };
}

/** Return the runtime execution scope affected by one authored command. */
export function executionInvalidatedNodeIds(
  document: AuthoredGraphDocument,
  command: GraphCommand,
): Set<string> {
  switch (command.kind) {
    case "update_node_configuration":
    case "update_node_configuration_and_input_plugs":
    case "add_input_plug":
    case "remove_input_plug":
    case "set_input_plugs":
    case "bind_artifact_type":
    case "reset_artifact_type_binding":
    case "refresh_node":
      return executionDescendants(document, [command.node_id]);
    case "reorder_input_plug":
      return inputPlugMove(document, command)
        ? executionDescendants(document, [command.node_id])
        : new Set();
    case "add_edge":
      return executionDescendants(document, [command.edge.to_node]);
    case "update_edge": {
      if (Object.keys(command.update).every((key) => key === "route_offset")) {
        return new Set();
      }
      const edge = document.edges.find(
        (candidate) => candidate.id === command.edge_id,
      );
      return edge ? executionDescendants(document, [edge.to_node]) : new Set();
    }
    case "remove_edges":
      return executionDescendants(
        document,
        document.edges
          .filter((edge) => command.edge_ids.includes(edge.id))
          .map((edge) => edge.to_node),
      );
    case "add_origin":
      return executionDescendants(document, [command.origin.to_node]);
    case "update_origin": {
      const origin = document.origins.find(
        (candidate) => candidate.id === command.origin_id,
      );
      return origin
        ? executionDescendants(document, [origin.to_node])
        : new Set();
    }
    case "remove_origins":
      return executionDescendants(
        document,
        document.origins
          .filter((origin) => command.origin_ids.includes(origin.id))
          .map((origin) => origin.to_node),
      );
    case "remove_nodes":
      return readersOfRemovedNodes(document, command.node_ids);
    case "remove_graph":
      return readersOfRemovedNodes(
        document,
        graphMembers(document, command.graph_id).nodes.map((node) => node.id),
      );
    case "replace_document":
      return new Set(document.nodes.map((node) => node.id));
    // Names, places, frames and everything drawn beside the steps.
    case "rename_project":
    case "create_graph":
    case "rename_graph":
    case "update_graph_style":
    case "move_empty_graph":
    case "assign_to_graph":
    case "dissolve_graph":
    case "add_node":
    case "duplicate_nodes":
    case "move_nodes":
    case "update_node_layout":
    case "add_card":
    case "update_card":
    case "move_cards":
    case "remove_cards":
    case "upsert_binding":
    case "remove_bindings":
    case "add_note":
    case "update_note":
    case "move_notes":
    case "remove_notes":
    case "upsert_view":
    case "remove_view":
      return new Set();
  }
}

// --- Applying a command -----------------------------------------------------

interface Identified {
  readonly id: string;
}

type ItemKind = "graph" | "node" | "edge" | "origin" | "card" | "note";

function itemOrThrow<Item extends Identified>(
  items: readonly Item[],
  id: string,
  what: ItemKind,
): Item {
  const item = items.find((candidate) => candidate.id === id);
  if (!item) throw new Error(`Graph command targets missing ${what} ${id}`);
  return item;
}

function refuseDuplicate(
  items: readonly Identified[],
  id: string,
  what: ItemKind,
): void {
  if (items.some((item) => item.id === id))
    throw new Error(`Graph command adds duplicate ${what} ${id}`);
}

function replaceItem<Item extends Identified>(
  items: readonly Item[],
  id: string,
  what: ItemKind,
  update: (item: Item) => Item,
): readonly Item[] {
  itemOrThrow(items, id, what);
  return items.map((item) => (item.id === id ? update(item) : item));
}

/** `items` with `value` in place of the one with its id, or at the end. */
function upsertItem<Item extends Identified>(
  items: readonly Item[],
  value: Item,
): readonly Item[] {
  return items.some((item) => item.id === value.id)
    ? items.map((item) => (item.id === value.id ? value : item))
    : [...items, value];
}

function moveItems<
  Item extends Identified & { readonly position: CanvasPoint },
>(
  items: readonly Item[],
  moved: readonly (Identified & CanvasPoint)[],
  what: ItemKind,
): readonly Item[] {
  for (const { id } of moved) itemOrThrow(items, id, what);
  const positions = new Map(moved.map(({ id, x, y }) => [id, { x, y }]));
  return items.map((item) => {
    const position = positions.get(item.id);
    return position ? { ...item, position } : item;
  });
}

function updateNode(
  document: AuthoredGraphDocument,
  nodeId: string,
  update: (node: CanvasNode) => CanvasNode,
): AuthoredGraphDocument {
  return {
    ...document,
    nodes: replaceItem(document.nodes, nodeId, "node", update),
  };
}

/** Replace a node's plugs, and drop what fed one of the plugs that went away. */
function withInputPlugs(
  document: AuthoredGraphDocument,
  nodeId: string,
  plugs: readonly InputPlug[],
): AuthoredGraphDocument {
  const kept = new Set(plugs.map((plug) => plug.id));
  const survives = (feed: CanvasEdge | CanvasOrigin) =>
    feed.to_node !== nodeId || !feed.to_plug || kept.has(feed.to_plug);
  return {
    ...updateNode(document, nodeId, (node) => ({
      ...node,
      input_plugs: plugs.map(projectInputPlug),
    })),
    edges: document.edges.filter(survives),
    origins: document.origins.filter(survives),
  };
}

/** An origin forgets a card that is gone; the value it was handed stays. */
function withoutMissingCards(
  origin: CanvasOrigin,
  cards: readonly CanvasCard[],
): CanvasOrigin {
  const owners = origin.source_card_ids;
  if (!owners) return origin;
  const known = new Set<string | null>(cards.map((card) => card.id));
  if (owners.every((owner) => owner === null || known.has(owner)))
    return origin;
  return {
    ...origin,
    source_card_ids: owners.map((owner) => (known.has(owner) ? owner : null)),
  };
}

/** A new step, never the refresh count of the step it was copied from. */
function withNewNode(
  document: AuthoredGraphDocument,
  node: CanvasNode,
): AuthoredGraphDocument {
  refuseDuplicate(document.nodes, node.id, "node");
  if (node.graph_id) itemOrThrow(document.graphs, node.graph_id, "graph");
  return {
    ...document,
    nodes: [
      ...document.nodes,
      { ...projectCanvasNode(node), refresh_generation: 0 },
    ],
  };
}

/**
 * Drop items and everything that only made sense with them.
 *
 * A removed step takes its wires and origins along, and a card that showed it
 * stays, empty. A removed card takes its selection links along and leaves the
 * value it handed to an origin. An id that is already gone is ignored.
 */
function removeItems(
  document: AuthoredGraphDocument,
  removed: {
    readonly nodeIds?: readonly string[];
    readonly cardIds?: readonly string[];
    readonly noteIds?: readonly string[];
  },
): AuthoredGraphDocument {
  const nodeIds = new Set(removed.nodeIds);
  const cardIds = new Set(removed.cardIds);
  const noteIds = new Set(removed.noteIds);
  const cards = document.cards
    .filter((card) => !cardIds.has(card.id))
    .map((card) =>
      card.source?.kind === "output" && nodeIds.has(card.source.node_id)
        ? { ...card, source: null }
        : card,
    );
  const next = {
    ...document,
    nodes: document.nodes.filter((node) => !nodeIds.has(node.id)),
    edges: document.edges.filter(
      (edge) => !nodeIds.has(edge.from_node) && !nodeIds.has(edge.to_node),
    ),
    origins: document.origins
      .filter((origin) => !nodeIds.has(origin.to_node))
      .map((origin) => withoutMissingCards(origin, cards)),
    cards,
    bindings: document.bindings.filter(
      (binding) =>
        !cardIds.has(binding.source_card_id) &&
        !cardIds.has(binding.target_card_id),
    ),
    notes: document.notes.filter((note) => !noteIds.has(note.id)),
    views: pruneViews(document.views, document.cards, { nodeIds, cardIds }),
  };
  return {
    ...next,
    graphs: framesAfterEdit(document.graphs, document, next),
  };
}

function assignToGraph(
  document: AuthoredGraphDocument,
  graphId: string | null,
  members: readonly CanvasMemberRef[],
): AuthoredGraphDocument {
  if (graphId !== null) itemOrThrow(document.graphs, graphId, "graph");
  const chosen = {
    node: new Set<string>(),
    card: new Set<string>(),
    note: new Set<string>(),
  };
  const items = {
    node: document.nodes,
    card: document.cards,
    note: document.notes,
  };
  for (const { kind, id } of members) {
    itemOrThrow<Identified>(items[kind], id, kind);
    chosen[kind].add(id);
  }
  const next = {
    ...document,
    nodes: document.nodes.map((node) =>
      chosen.node.has(node.id) ? { ...node, graph_id: graphId } : node,
    ),
    cards: document.cards.map((card) =>
      chosen.card.has(card.id) ? { ...card, graph_id: graphId } : card,
    ),
    notes: document.notes.map((note) =>
      chosen.note.has(note.id) ? { ...note, graph_id: graphId } : note,
    ),
  };
  return {
    ...next,
    graphs: framesAfterEdit(document.graphs, document, next),
  };
}

/** Drop a frame. The caller has already moved or removed its members. */
function withoutFrame(
  document: AuthoredGraphDocument,
  graphId: string,
): AuthoredGraphDocument {
  return {
    ...document,
    graphs: document.graphs.filter((graph) => graph.id !== graphId),
    views: pruneViews(document.views, document.cards, {
      graphIds: new Set([graphId]),
    }),
  };
}

function refuseTakenGraphName(
  graphs: readonly CanvasGraph[],
  graphId: string,
  name: string,
): void {
  const folded = name.trim().toLowerCase();
  for (const graph of graphs) {
    if (graph.id !== graphId && graph.name.toLowerCase() === folded)
      throw new Error(`Another graph is already called “${graph.name}”.`);
  }
}

/** The server refuses this too: the way back would be a checkpoint restore. */
function refuseWhileCalled(
  document: AuthoredGraphDocument,
  graphId: string,
): void {
  const graph = itemOrThrow(document.graphs, graphId, "graph");
  if (
    document.nodes.some(
      (node) => node.kind === "call" && node.operator_id === graphId,
    )
  )
    throw new Error(
      `“${graph.name}” is still called. Remove its call steps first.`,
    );
}

/**
 * Apply one command to an already-normalized authored document, the way the
 * server folds it (`grafy_core/domain/collaboration.py`), without
 * re-normalizing or deep-cloning the whole canvas.
 */
export function applyGraphCommandNormalized(
  document: AuthoredGraphDocument,
  command: GraphCommand,
): AuthoredGraphDocument {
  switch (command.kind) {
    case "rename_project":
      return { ...document, name: command.name };

    // Graphs
    case "create_graph": {
      refuseDuplicate(document.graphs, command.graph.id, "graph");
      refuseTakenGraphName(
        document.graphs,
        command.graph.id,
        command.graph.name,
      );
      return assignToGraph(
        {
          ...document,
          graphs: [...document.graphs, projectCanvasGraph(command.graph)],
        },
        command.graph.id,
        command.members,
      );
    }
    case "rename_graph":
      refuseTakenGraphName(document.graphs, command.graph_id, command.name);
      return {
        ...document,
        graphs: replaceItem(
          document.graphs,
          command.graph_id,
          "graph",
          (graph) => projectCanvasGraph({ ...graph, name: command.name }),
        ),
      };
    case "update_graph_style":
      return {
        ...document,
        graphs: replaceItem(
          document.graphs,
          command.graph_id,
          "graph",
          (graph) => projectCanvasGraph({ ...graph, color: command.color }),
        ),
      };
    case "move_empty_graph":
      return {
        ...document,
        graphs: replaceItem(
          document.graphs,
          command.graph_id,
          "graph",
          (graph) => ({
            ...graph,
            empty_position: projectPoint(command.position),
          }),
        ),
      };
    case "assign_to_graph":
      return assignToGraph(document, command.graph_id, command.members);
    case "dissolve_graph": {
      refuseWhileCalled(document, command.graph_id);
      const { nodes, cards, notes } = graphMembers(document, command.graph_id);
      const loose = assignToGraph(document, null, [
        ...nodes.map(({ id }) => ({ kind: "node" as const, id })),
        ...cards.map(({ id }) => ({ kind: "card" as const, id })),
        ...notes.map(({ id }) => ({ kind: "note" as const, id })),
      ]);
      return withoutFrame(loose, command.graph_id);
    }
    case "remove_graph": {
      refuseWhileCalled(document, command.graph_id);
      const { nodes, cards, notes } = graphMembers(document, command.graph_id);
      const emptied = removeItems(document, {
        nodeIds: nodes.map(({ id }) => id),
        cardIds: cards.map(({ id }) => id),
        noteIds: notes.map(({ id }) => id),
      });
      return withoutFrame(emptied, command.graph_id);
    }

    // Steps
    case "add_node":
      return withNewNode(document, command.node);
    case "duplicate_nodes": {
      for (const { source_node_id } of command.duplicates)
        itemOrThrow(document.nodes, source_node_id, "node");
      let next = document;
      for (const { node } of command.duplicates) next = withNewNode(next, node);
      return next;
    }
    case "remove_nodes":
      return removeItems(document, { nodeIds: command.node_ids });
    case "move_nodes":
      return {
        ...document,
        nodes: moveItems(
          document.nodes,
          command.positions.map(({ node_id, x, y }) => ({ id: node_id, x, y })),
          "node",
        ),
      };
    case "update_node_configuration":
      return updateNode(document, command.node_id, (node) => ({
        ...node,
        config: {
          ...node.config,
          [command.field]: structuredClone(command.value),
        },
      }));
    case "update_node_layout":
      return updateNode(document, command.node_id, (node) => ({
        ...node,
        layout: projectNodeLayout(command.layout),
      }));
    case "add_input_plug":
      return updateNode(document, command.node_id, (node) => ({
        ...node,
        input_plugs: [...node.input_plugs, projectInputPlug(command.plug)],
      }));
    case "remove_input_plug": {
      const node = itemOrThrow(document.nodes, command.node_id, "node");
      return withInputPlugs(
        document,
        command.node_id,
        node.input_plugs.filter((plug) => plug.id !== command.plug_id),
      );
    }
    case "reorder_input_plug": {
      const move = inputPlugMove(document, command);
      if (!move) return document;
      const { positions, plugs, from, to } = move;
      const [moved] = plugs.splice(from, 1);
      plugs.splice(to, 0, moved!);
      return updateNode(document, command.node_id, (node) => {
        const input_plugs = [...node.input_plugs];
        for (const [index, position] of positions.entries()) {
          input_plugs[position] = plugs[index]!;
        }
        return { ...node, input_plugs };
      });
    }
    case "set_input_plugs":
      return withInputPlugs(document, command.node_id, command.input_plugs);
    case "update_node_configuration_and_input_plugs":
      return withInputPlugs(
        updateNode(document, command.node_id, (node) => ({
          ...node,
          config: structuredClone(command.config),
        })),
        command.node_id,
        command.input_plugs,
      );
    case "bind_artifact_type":
      return updateNode(document, command.node_id, (node) => ({
        ...node,
        artifact_type_bindings: [
          ...node.artifact_type_bindings.filter(
            (binding) => binding.variable !== command.variable,
          ),
          projectArtifactTypeBinding({
            variable: command.variable,
            artifact_type: command.artifact_type,
          }),
        ],
      }));
    case "reset_artifact_type_binding":
      return updateNode(document, command.node_id, (node) => ({
        ...node,
        artifact_type_bindings: node.artifact_type_bindings.filter(
          (binding) => binding.variable !== command.variable,
        ),
      }));
    case "refresh_node":
      return updateNode(document, command.node_id, (node) => ({
        ...node,
        refresh_generation: node.refresh_generation + 1,
      }));

    // Wires and values
    case "add_edge":
      refuseDuplicate(document.edges, command.edge.id, "edge");
      return {
        ...document,
        edges: [...document.edges, projectCanvasEdge(command.edge)],
      };
    case "update_edge":
      return {
        ...document,
        edges: replaceItem(document.edges, command.edge_id, "edge", (edge) =>
          projectCanvasEdge({ ...edge, ...command.update }),
        ),
      };
    case "remove_edges": {
      const removed = new Set(command.edge_ids);
      return {
        ...document,
        edges: document.edges.filter((edge) => !removed.has(edge.id)),
      };
    }
    case "add_origin":
      refuseDuplicate(document.origins, command.origin.id, "origin");
      return {
        ...document,
        origins: [
          ...document.origins,
          withoutMissingCards(
            projectCanvasOrigin(command.origin),
            document.cards,
          ),
        ],
      };
    case "update_origin":
      return {
        ...document,
        origins: replaceItem(
          document.origins,
          command.origin_id,
          "origin",
          (origin) =>
            withoutMissingCards(
              projectCanvasOrigin({ ...origin, ...command.update }),
              document.cards,
            ),
        ),
      };
    case "remove_origins": {
      const removed = new Set(command.origin_ids);
      return {
        ...document,
        origins: document.origins.filter((origin) => !removed.has(origin.id)),
      };
    }

    // Cards, notes, selection links and Views
    case "add_card":
      refuseDuplicate(document.cards, command.card.id, "card");
      if (command.card.graph_id)
        itemOrThrow(document.graphs, command.card.graph_id, "graph");
      return {
        ...document,
        cards: [...document.cards, projectCanvasCard(command.card)],
      };
    case "update_card":
      return {
        ...document,
        cards: replaceItem(document.cards, command.card_id, "card", (card) =>
          projectCanvasCard({ ...card, ...command.update }),
        ),
      };
    case "move_cards":
      return {
        ...document,
        cards: moveItems(
          document.cards,
          command.positions.map(({ card_id, x, y }) => ({ id: card_id, x, y })),
          "card",
        ),
      };
    case "remove_cards":
      return removeItems(document, { cardIds: command.card_ids });
    case "upsert_binding":
      return {
        ...document,
        bindings: upsertItem(
          document.bindings,
          projectCanvasBinding(command.binding),
        ),
      };
    case "remove_bindings": {
      const removed = new Set(command.binding_ids);
      return {
        ...document,
        bindings: document.bindings.filter(
          (binding) => !removed.has(binding.id),
        ),
      };
    }
    case "add_note":
      refuseDuplicate(document.notes, command.note.id, "note");
      if (command.note.graph_id)
        itemOrThrow(document.graphs, command.note.graph_id, "graph");
      return {
        ...document,
        notes: [...document.notes, projectCanvasNote(command.note)],
      };
    case "update_note":
      return {
        ...document,
        notes: replaceItem(document.notes, command.note_id, "note", (note) =>
          projectCanvasNote({ ...note, ...command.update }),
        ),
      };
    case "move_notes":
      return {
        ...document,
        notes: moveItems(
          document.notes,
          command.positions.map(({ note_id, x, y }) => ({ id: note_id, x, y })),
          "note",
        ),
      };
    case "remove_notes":
      return removeItems(document, { noteIds: command.note_ids });
    case "upsert_view":
      return {
        ...document,
        views: upsertItem(document.views, structuredClone(command.view)),
      };
    case "remove_view":
      return {
        ...document,
        views: document.views.filter((view) => view.id !== command.view_id),
      };

    case "replace_document":
      return authoredGraphDocument(createCanvasDraft(command.document));
  }
}

/** Normalize the document, apply one command, and return the result. */
export function applyGraphCommand(
  document: AuthoredGraphDocument,
  command: GraphCommand,
): AuthoredGraphDocument {
  const normalized = authoredGraphDocument(createCanvasDraft(document));
  const next = applyGraphCommandNormalized(normalized, command);
  return next === normalized ? document : next;
}
