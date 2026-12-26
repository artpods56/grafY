import type {
  CanvasBinding,
  CanvasCard,
  CanvasNote,
  ProjectView,
} from "@/lib/api";

import {
  canvasNoteFromNode,
  noteNodeFromCanvas,
  type NoteNode,
} from "../authoring/annotations";
import type {
  AuthoredGraphDocument,
  CanvasCardUpdate,
  CanvasNoteUpdate,
  GraphCommand,
} from "../authoring/graph-document";
import type { CanvasMemberRef } from "../authoring/graph-frames";
import {
  hydrateNodeLayout,
  serializeNodeLayout,
  type WorkflowNodeLayout,
} from "../authoring/node-layout";
import type {
  WorkflowEdgeProjection,
  WorkflowEdgeRouteOffset,
  WorkflowEdgeRouteOption,
  WorkflowNode,
  XYPosition,
} from "../authoring/types";
import {
  ARTIFACT_CARD_LAYOUT_BOUNDS,
  type ArtifactCardValue,
} from "./artifact-card";
import type { ArtifactCardBinding } from "./artifact-interactions";
import { pruneViews } from "./saved-views";

export const ARTIFACT_CARD_NODE_TYPE = "grafyArtifactCardNode";
export const ARTIFACT_CARD_EDGE_TYPE = "grafyArtifactCardEdge";
export const CARD_INPUT_HANDLE_ID = "card-input";

export interface ArtifactCardNodeData {
  layout: WorkflowNodeLayout | null;
  mode: string | null;
  /** Optional user-friendly card title; falls back to the artifact type label. */
  title?: string | null;
  /** A node-less card: the artifacts it presents, in the order it passes them. */
  artifactRef?: ArtifactCardValue | null;
}

export interface ArtifactCardNode {
  id: string;
  type?: typeof ARTIFACT_CARD_NODE_TYPE;
  /** The Graph the card stands in, or null for a loose one. */
  graphId?: string | null;
  position: XYPosition;
  selected?: boolean;
  data: ArtifactCardNodeData;
}

export interface ArtifactCardEdgeUpdate {
  projection?: WorkflowEdgeProjection | null;
}

export interface ArtifactCardEdgeData {
  sourcePortName: string;
  projection?: WorkflowEdgeProjection;
  projectionTitle?: string;
  routeOffset?: WorkflowEdgeRouteOffset;
  routeOptions?: readonly WorkflowEdgeRouteOption[];
}

export interface ArtifactCardEdge {
  id: string;
  type?: typeof ARTIFACT_CARD_EDGE_TYPE;
  source: string;
  target: string;
  targetHandle?: string | null;
  selected?: boolean;
  data?: ArtifactCardEdgeData;
}

export type CanvasWorkflowNode = WorkflowNode;

/**
 * The cards, notes, selection links and Views of the canvas, in the shape its
 * drawing code reads. It is a projection of the authored document
 * (`cardLayerFromCanvas`), never a second copy: an edit of the layer goes back
 * into the document as the commands `cardLayerCommands` finds.
 *
 * A card's `source` is drawn as a line from the step it shows, so a card that
 * shows an output has an edge here and one that holds artifacts has their
 * reference.
 */
export interface ArtifactCardCanvasState {
  nodes: ArtifactCardNode[];
  edges: ArtifactCardEdge[];
  bindings: ArtifactCardBinding[];
  notes: NoteNode[];
  views: readonly ProjectView[];
}

/** The parts of a canvas the card layer draws. */
export interface CardLayerCanvas {
  readonly cards: readonly CanvasCard[];
  readonly bindings: readonly CanvasBinding[];
  readonly notes: readonly CanvasNote[];
  readonly views: readonly ProjectView[];
}

const NOTHING_SELECTED: ReadonlySet<string> = new Set();

export function cardLayerFromCanvas(
  canvas: CardLayerCanvas,
  selectedIds: ReadonlySet<string> = NOTHING_SELECTED,
): ArtifactCardCanvasState {
  const nodes: ArtifactCardNode[] = [];
  const edges: ArtifactCardEdge[] = [];
  for (const card of canvas.cards) {
    const { source } = card;
    nodes.push({
      id: card.id,
      type: ARTIFACT_CARD_NODE_TYPE,
      graphId: card.graph_id ?? null,
      position: { x: card.position.x, y: card.position.y },
      ...(selectedIds.has(card.id) ? { selected: true } : {}),
      data: {
        layout: hydrateNodeLayout(card.layout, ARTIFACT_CARD_LAYOUT_BOUNDS),
        mode: card.mode ?? null,
        title: card.title ?? null,
        artifactRef: source?.kind === "artifact" ? source.artifact_ref : null,
      },
    });
    if (source?.kind !== "output") continue;
    edges.push({
      id: cardEdgeId(card.id),
      type: ARTIFACT_CARD_EDGE_TYPE,
      source: source.node_id,
      target: card.id,
      targetHandle: CARD_INPUT_HANDLE_ID,
      data: {
        sourcePortName: source.port,
        ...(source.projection?.path.length
          ? { projection: { path: [...source.projection.path] } }
          : {}),
        ...(source.route_offset
          ? {
              routeOffset: {
                x: source.route_offset.x,
                y: source.route_offset.y,
              },
            }
          : {}),
      },
    });
  }
  return {
    nodes,
    edges,
    bindings: canvas.bindings.map((binding) => ({
      id: binding.id,
      sourceCardId: binding.source_card_id,
      targetCardId: binding.target_card_id,
      mappings: binding.mappings.map((mapping) => ({
        sourceField: mapping.source_field,
        targetField: mapping.target_field,
      })),
      effects: [...binding.effects],
      emptySelection: binding.empty_selection,
    })),
    notes: canvas.notes.map((note) => ({
      ...noteNodeFromCanvas(note),
      ...(selectedIds.has(note.id) ? { selected: true } : {}),
    })),
    views: canvas.views,
  };
}

/** The line into a card has no id of its own on the canvas: a card has one. */
export function cardEdgeId(cardId: string): string {
  return `card-link-${cardId}`;
}

/** The layer as the document stores it, without what lost its card. */
export function canvasFromCardLayer(
  state: ArtifactCardCanvasState,
): CardLayerCanvas {
  const feeds = new Map(state.edges.map((edge) => [edge.target, edge]));
  const cardIds = new Set(state.nodes.map((node) => node.id));
  const missingCardIds = new Set<string>();
  for (const { panes } of state.views) {
    for (const { source } of panes) {
      if (source.kind === "card" && !cardIds.has(source.card_id))
        missingCardIds.add(source.card_id);
    }
  }
  return {
    cards: state.nodes.map((node) => ({
      id: node.id,
      graph_id: node.graphId ?? null,
      position: { x: node.position.x, y: node.position.y },
      layout: serializeNodeLayout(
        node.data.layout,
        ARTIFACT_CARD_LAYOUT_BOUNDS,
      ),
      mode: node.data.mode,
      title: node.data.title?.trim() || null,
      source: cardSource(node, feeds.get(node.id)),
    })),
    bindings: state.bindings
      .filter(
        ({ sourceCardId, targetCardId }) =>
          cardIds.has(sourceCardId) && cardIds.has(targetCardId),
      )
      .map((binding) => ({
        id: binding.id,
        source_card_id: binding.sourceCardId,
        target_card_id: binding.targetCardId,
        mappings: binding.mappings.flatMap((mapping) => {
          const sourceField = mapping.sourceField.trim();
          const targetField = mapping.targetField.trim();
          if (!sourceField || !targetField) return [];
          return [{ source_field: sourceField, target_field: targetField }];
        }),
        effects: [...binding.effects],
        empty_selection: binding.emptySelection,
      })),
    notes: state.notes.map(canvasNoteFromNode),
    views: pruneViews(state.views, [], { cardIds: missingCardIds }),
  };
}

/** What a card shows: the output its line comes from, else what it holds. */
function cardSource(
  node: ArtifactCardNode,
  feed: ArtifactCardEdge | undefined,
): CanvasCard["source"] {
  if (feed) {
    const { projection, routeOffset, sourcePortName = "" } = feed.data ?? {};
    return {
      kind: "output",
      node_id: feed.source,
      port: sourcePortName,
      projection: projection ? { path: [...projection.path] } : null,
      route_offset: routeOffset ? { x: routeOffset.x, y: routeOffset.y } : null,
    };
  }
  const { artifactRef } = node.data;
  return artifactRef ? { kind: "artifact", artifact_ref: artifactRef } : null;
}

const CARD_FIELDS = ["layout", "mode", "title", "source"] as const;
const NOTE_FIELDS = ["layout", "text", "color"] as const;

/**
 * The commands that turn the document's cards, notes, selection links and Views
 * into `next`.
 *
 * Only what differs is named, so two people who edit different cards do not
 * undo each other. What the document drops on its own when a card goes (its
 * selection links, its View panes) needs no command.
 */
export function cardLayerCommands(
  document: AuthoredGraphDocument,
  next: ArtifactCardCanvasState,
): GraphCommand[] {
  // Read through the same projection as `next`, so a layout the canvas clamps
  // does not count as an edit.
  const before = canvasFromCardLayer(cardLayerFromCanvas(document));
  const after = canvasFromCardLayer(next);
  const cards = compareItems(before.cards, after.cards);
  const notes = compareItems(before.notes, after.notes);
  const commands: GraphCommand[] = [];

  if (cards.removedIds.length)
    commands.push({ kind: "remove_cards", card_ids: cards.removedIds });
  if (notes.removedIds.length)
    commands.push({ kind: "remove_notes", note_ids: notes.removedIds });
  for (const card of cards.added) commands.push({ kind: "add_card", card });
  for (const note of notes.added) commands.push({ kind: "add_note", note });

  commands.push(...membershipCommands(cards.kept, notes.kept));
  for (const [was, card] of cards.kept) {
    const update: CanvasCardUpdate = changedFields(was, card, CARD_FIELDS);
    if (Object.keys(update).length)
      commands.push({ kind: "update_card", card_id: card.id, update });
  }
  for (const [was, note] of notes.kept) {
    const update: CanvasNoteUpdate = changedFields(was, note, NOTE_FIELDS);
    if (Object.keys(update).length)
      commands.push({ kind: "update_note", note_id: note.id, update });
  }
  const movedCards = cards.kept.filter(positionChanged);
  if (movedCards.length)
    commands.push({
      kind: "move_cards",
      positions: movedCards.map(([, { id, position }]) => ({
        card_id: id,
        ...position,
      })),
    });
  const movedNotes = notes.kept.filter(positionChanged);
  if (movedNotes.length)
    commands.push({
      kind: "move_notes",
      positions: movedNotes.map(([, { id, position }]) => ({
        note_id: id,
        ...position,
      })),
    });

  const cardIds = new Set(cards.removedIds);
  const bindings = compareItems(
    before.bindings.filter(
      (binding) =>
        !cardIds.has(binding.source_card_id) &&
        !cardIds.has(binding.target_card_id),
    ),
    after.bindings,
  );
  if (bindings.removedIds.length)
    commands.push({
      kind: "remove_bindings",
      binding_ids: bindings.removedIds,
    });
  for (const binding of bindings.written)
    commands.push({ kind: "upsert_binding", binding });

  const views = compareItems(
    pruneViews(before.views, document.cards, { cardIds }),
    after.views,
  );
  for (const view_id of views.removedIds)
    commands.push({ kind: "remove_view", view_id });
  for (const view of views.written)
    commands.push({ kind: "upsert_view", view });
  return commands;
}

interface ItemChanges<Item> {
  readonly removedIds: readonly string[];
  readonly added: readonly Item[];
  /** Each item on both sides, as it was and as it is. */
  readonly kept: readonly (readonly [was: Item, is: Item])[];
  /** What is new or reads differently. */
  readonly written: readonly Item[];
}

function compareItems<Item extends { readonly id: string }>(
  before: readonly Item[],
  after: readonly Item[],
): ItemChanges<Item> {
  const beforeById = new Map(before.map((item) => [item.id, item]));
  const afterIds = new Set(after.map((item) => item.id));
  const added: Item[] = [];
  const kept: [Item, Item][] = [];
  const written: Item[] = [];
  for (const item of after) {
    const was = beforeById.get(item.id);
    if (was) kept.push([was, item]);
    else added.push(item);
    if (!was || !sameJson(was, item)) written.push(item);
  }
  return {
    removedIds: before
      .filter((item) => !afterIds.has(item.id))
      .map((item) => item.id),
    added,
    kept,
    written,
  };
}

function sameJson(left: unknown, right: unknown): boolean {
  return left === right || JSON.stringify(left) === JSON.stringify(right);
}

function changedFields<Item, Field extends keyof Item>(
  was: Item,
  is: Item,
  fields: readonly Field[],
): Partial<Pick<Item, Field>> {
  const changed: Partial<Pick<Item, Field>> = {};
  for (const field of fields) {
    if (!sameJson(was[field], is[field])) changed[field] = is[field];
  }
  return changed;
}

function positionChanged([was, is]: readonly [
  { readonly position: XYPosition },
  { readonly position: XYPosition },
]): boolean {
  return was.position.x !== is.position.x || was.position.y !== is.position.y;
}

/** One `assign_to_graph` for each Graph that gained cards or notes. */
function membershipCommands(
  cards: ItemChanges<CanvasCard>["kept"],
  notes: ItemChanges<CanvasNote>["kept"],
): GraphCommand[] {
  const membersByGraph = new Map<string | null, CanvasMemberRef[]>();
  const add = (graphId: string | null, member: CanvasMemberRef) => {
    const members = membersByGraph.get(graphId);
    if (members) members.push(member);
    else membersByGraph.set(graphId, [member]);
  };
  for (const [was, { id, graph_id = null }] of cards) {
    if (was.graph_id !== graph_id) add(graph_id, { kind: "card", id });
  }
  for (const [was, { id, graph_id = null }] of notes) {
    if (was.graph_id !== graph_id) add(graph_id, { kind: "note", id });
  }
  return [...membersByGraph].map(([graph_id, members]) => ({
    kind: "assign_to_graph",
    graph_id,
    members,
  }));
}
