import type { ArtifactOriginEdge } from "../../artifacts/artifact-origin-edge";
import {
  cardLayerFromCanvas,
  type CanvasWorkflowNode,
} from "../../artifacts/card-presentation";
import {
  applyGraphCommandNormalized,
  type AuthoredGraphDocument,
  type AuthoredGraphEdge,
  type AuthoredGraphNode,
  type AuthoredGraphOrigin,
  type GraphCommand,
} from "../../authoring/graph-document";
import {
  graphMemberIds,
  type CanvasMemberRef,
} from "../../authoring/graph-frames";
import { canvasMemberRefs } from "../../cell-canvas/cell-document-adapter";
import { partitionCellRemovals } from "../workbench-cell-canvas";

/**
 * Undo for a delete: a snapshot of what one delete batch removed, taken from the
 * document before it, and the batch that puts it back. Pure.
 *
 * Nothing here is a document-wide undo. The snapshot holds what went — steps,
 * pipes, held values, cards, notes, selection links and Graph frames — plus the
 * state the delete left its surviving neighbours in, including a card that kept
 * its place but had its shown output frozen onto it by an unlink. Undo re-adds
 * the removed things with the same ids, and only while everything is "still as
 * we left them": no removed id has come back, and no neighbour or rewritten card
 * has changed since (a peer's move does not count; a peer's edit does).
 */

type CanvasCard = AuthoredGraphDocument["cards"][number];

export interface DeleteSnapshot {
  /** Things removed: steps, artifact cards, notes and frames. */
  readonly cardCount: number;
  /** Pipes removed on their own or with a card, the lines into cards included. */
  readonly pipeCount: number;
  readonly graphs: AuthoredGraphDocument["graphs"];
  readonly nodes: readonly AuthoredGraphNode[];
  readonly edges: readonly AuthoredGraphEdge[];
  readonly origins: readonly AuthoredGraphOrigin[];
  /** Origins the delete rewrote rather than removed (a card's share of a value). */
  readonly changedOrigins: readonly {
    readonly before: AuthoredGraphOrigin;
    readonly after: AuthoredGraphOrigin;
  }[];
  /** Surviving steps a removed pipe or origin touched, as the delete left them. */
  readonly neighbours: readonly AuthoredGraphNode[];
  readonly cards: AuthoredGraphDocument["cards"];
  /** Surviving cards that show something else now (a frozen snapshot, or nothing). */
  readonly changedCards: readonly {
    readonly before: CanvasCard;
    readonly after: CanvasCard;
  }[];
  readonly bindings: AuthoredGraphDocument["bindings"];
  readonly notes: AuthoredGraphDocument["notes"];
  /** What stayed on the canvas when its frame went, by the frame's Graph. */
  readonly freedMembers: ReadonlyMap<string, readonly string[]>;
}

/** What undo applies: one room batch, and what it brings back for the selection. */
export interface UndoBatch {
  readonly commands: readonly GraphCommand[];
  readonly restored: {
    readonly nodeIds: readonly string[];
    readonly cardIds: readonly string[];
    readonly noteIds: readonly string[];
    readonly graphIds: readonly string[];
  };
}

/** The document a delete of `cardIds` and `pipeIds` leaves. */
export function documentAfterDelete(
  document: AuthoredGraphDocument,
  cardIds: readonly string[],
  pipeIds: readonly string[],
  originEdges: readonly Pick<
    ArtifactOriginEdge,
    "id" | "source" | "target" | "data"
  >[] = [],
  nodes: readonly CanvasWorkflowNode[] = [],
): AuthoredGraphDocument {
  return partitionCellRemovals(
    cardIds,
    pipeIds,
    document,
    cardLayerFromCanvas(document),
    originEdges,
    nodes,
  ).graphCommands.reduce(applyGraphCommandNormalized, document);
}

function byId<T extends { readonly id: string }>(
  items: readonly T[],
): Map<string, T> {
  return new Map(items.map((item) => [item.id, item]));
}

function missingFrom<T extends { readonly id: string }>(
  before: readonly T[],
  after: readonly T[],
): T[] {
  const kept = new Set(after.map((item) => item.id));
  return before.filter((item) => !kept.has(item.id));
}

/** Structural equality over plain JSON-like values, ignoring key order. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (
    a === null ||
    b === null ||
    typeof a !== "object" ||
    typeof b !== "object"
  )
    return a === undefined && b === undefined;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return (
      a.length === b.length &&
      a.every((item, index) => sameValue(item, b[index]))
    );
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) {
    if (!sameValue(left[key], right[key])) return false;
  }
  return true;
}

/** A step as a neighbour is compared: where it sits is not a change to it. */
function withoutPlace(node: AuthoredGraphNode): Record<string, unknown> {
  const { position: _position, graph_id: _graphId, ...rest } = node;
  return rest;
}

/** What a card shows, without the bend a person can give its line. */
function shownSource({ source }: CanvasCard): unknown {
  return source?.kind === "output" ? { ...source, route_offset: null } : source;
}

/** A card as undo compares it: where it sits is not a change to it. */
function withoutCardPlace(card: CanvasCard): Record<string, unknown> {
  const { position: _position, ...rest } = card;
  return rest;
}

/**
 * What a delete removed, from the document before it and the one it left. Null
 * when it removed nothing.
 */
export function snapshotDelete(
  before: AuthoredGraphDocument,
  after: AuthoredGraphDocument,
): DeleteSnapshot | null {
  const graphs = missingFrom(before.graphs, after.graphs);
  const nodes = missingFrom(before.nodes, after.nodes);
  const edges = missingFrom(before.edges, after.edges);
  const origins = missingFrom(before.origins, after.origins);
  const cards = missingFrom(before.cards, after.cards);
  const bindings = missingFrom(before.bindings, after.bindings);
  const notes = missingFrom(before.notes, after.notes);
  const removed = new Set([...nodes, ...cards, ...notes].map(({ id }) => id));
  const freedMembers = new Map(
    graphs.map(({ id }) => [
      id,
      graphMemberIds(before, id).filter((member) => !removed.has(member)),
    ]),
  );

  const afterOrigins = byId(after.origins);
  const changedOrigins = before.origins.flatMap((origin) => {
    const next = afterOrigins.get(origin.id);
    return next && !sameValue(origin, next)
      ? [{ before: origin, after: next }]
      : [];
  });

  // Where a card sits is not what it shows, so a move is not a rewrite.
  const afterCards = byId(after.cards);
  const changedCards = before.cards.flatMap((card) => {
    const next = afterCards.get(card.id);
    return next && !sameValue(shownSource(card), shownSource(next))
      ? [{ before: card, after: next }]
      : [];
  });

  const afterNodes = byId(after.nodes);
  const touched = new Set<string>();
  for (const edge of edges) {
    touched.add(edge.from_node);
    touched.add(edge.to_node);
  }
  for (const origin of [...origins, ...changedOrigins.map((c) => c.before)]) {
    touched.add(origin.to_node);
  }
  const neighbours = [...touched].flatMap((id) => {
    const node = afterNodes.get(id);
    return node ? [node] : [];
  });

  const cardCount = removed.size + graphs.length;
  const cutLines = [...cards, ...changedCards.map((c) => c.before)].filter(
    (card) => card.source?.kind === "output",
  );
  const pipeCount =
    edges.length + cutLines.length + origins.length + changedOrigins.length;
  if (
    cardCount === 0 &&
    pipeCount === 0 &&
    origins.length === 0 &&
    changedOrigins.length === 0 &&
    changedCards.length === 0 &&
    bindings.length === 0
  ) {
    return null;
  }
  return {
    cardCount,
    pipeCount,
    graphs,
    nodes,
    edges,
    origins,
    changedOrigins,
    neighbours,
    cards,
    changedCards,
    bindings,
    notes,
    freedMembers,
  };
}

/** True when any id the snapshot removed, or a removed Graph's name, is in use again. */
function idReused(
  snapshot: DeleteSnapshot,
  document: AuthoredGraphDocument,
): boolean {
  const names = new Set(document.graphs.map(({ name }) => name.toLowerCase()));
  if (snapshot.graphs.some(({ name }) => names.has(name.toLowerCase())))
    return true;
  const kinds = [
    "graphs",
    "nodes",
    "edges",
    "origins",
    "cards",
    "bindings",
    "notes",
  ] as const;
  return kinds.some((kind) => {
    const present = new Set(document[kind].map((item) => item.id));
    return snapshot[kind].some((item) => present.has(item.id));
  });
}

/** True when a neighbour, a rewritten origin or a frozen card is no longer as the delete left it. */
function neighbourChanged(
  snapshot: DeleteSnapshot,
  document: AuthoredGraphDocument,
): boolean {
  const nodes = byId(document.nodes);
  for (const neighbour of snapshot.neighbours) {
    const now = nodes.get(neighbour.id);
    if (!now || !sameValue(withoutPlace(now), withoutPlace(neighbour))) {
      return true;
    }
  }
  const origins = byId(document.origins);
  for (const { after } of snapshot.changedOrigins) {
    const now = origins.get(after.id);
    if (!now || !sameValue(now, after)) return true;
  }
  const cards = byId(document.cards);
  for (const { after } of snapshot.changedCards) {
    const now = cards.get(after.id);
    // A card dragged somewhere else is still the card this delete left; one
    // that shows or says something else by now is not, and its snapshot is no longer ours.
    if (!now || !sameValue(withoutCardPlace(now), withoutCardPlace(after)))
      return true;
  }
  // The step a restored card shows has to be there to show.
  const steps = new Set([...nodes.keys(), ...snapshot.nodes.map((n) => n.id)]);
  return [
    ...snapshot.cards,
    ...snapshot.changedCards.map(({ before }) => before),
  ].some(
    ({ source }) => source?.kind === "output" && !steps.has(source.node_id),
  );
}

function inputSlotKey(
  toNode: string,
  toPort: string,
  toPlug?: string | null,
): string {
  return JSON.stringify([toNode, toPort, toPlug ?? null]);
}

/** True when a slot a removed origin or enabled edge wants to refill is already taken. */
function slotOccupied(
  snapshot: DeleteSnapshot,
  document: AuthoredGraphDocument,
): boolean {
  const replacedOriginIds = new Set(
    snapshot.changedOrigins.map(({ after }) => after.id),
  );
  const occupied = new Set<string>();
  for (const edge of document.edges) {
    if (edge.enabled === false) continue;
    occupied.add(inputSlotKey(edge.to_node, edge.to_port, edge.to_plug));
  }
  for (const origin of document.origins) {
    if (replacedOriginIds.has(origin.id)) continue;
    occupied.add(inputSlotKey(origin.to_node, origin.to_port, origin.to_plug));
  }
  for (const origin of [
    ...snapshot.origins,
    ...snapshot.changedOrigins.map(({ before }) => before),
  ]) {
    if (
      occupied.has(inputSlotKey(origin.to_node, origin.to_port, origin.to_plug))
    ) {
      return true;
    }
  }
  for (const edge of snapshot.edges) {
    if (edge.enabled === false) continue;
    if (occupied.has(inputSlotKey(edge.to_node, edge.to_port, edge.to_plug))) {
      return true;
    }
  }
  return false;
}

/**
 * The batch that puts a delete back, or null when it cannot: an id was re-used,
 * a neighbour changed, or a restored input slot is already occupied.
 */
export function undoBatch(
  snapshot: DeleteSnapshot,
  document: AuthoredGraphDocument,
): UndoBatch | null {
  if (
    idReused(snapshot, document) ||
    neighbourChanged(snapshot, document) ||
    slotOccupied(snapshot, document)
  ) {
    return null;
  }

  const graphIds = new Set(
    [...document.graphs, ...snapshot.graphs].map(({ id }) => id),
  );
  // Someone may have taken the frame away since.
  const inItsGraph = <T extends { readonly graph_id?: string | null }>(
    item: T,
  ): T =>
    item.graph_id && !graphIds.has(item.graph_id)
      ? { ...item, graph_id: null }
      : item;
  const cardIds = new Set(
    [...document.cards, ...snapshot.cards].map(({ id }) => id),
  );

  const commands: GraphCommand[] = [
    ...snapshot.graphs.map((graph): GraphCommand => ({
      kind: "create_graph",
      graph,
      members: looseMembers(document, snapshot.freedMembers.get(graph.id)),
    })),
    ...snapshot.nodes.map((node): GraphCommand => ({
      kind: "add_node",
      node: inItsGraph(node),
    })),
    ...snapshot.cards.map((card): GraphCommand => ({
      kind: "add_card",
      card: inItsGraph(card),
    })),
    ...snapshot.notes.map((note): GraphCommand => ({
      kind: "add_note",
      note: inItsGraph(note),
    })),
    // The restored line shows the live output again.
    ...snapshot.changedCards.map(({ before }): GraphCommand => ({
      kind: "update_card",
      card_id: before.id,
      update: { source: before.source },
    })),
    ...(snapshot.changedOrigins.length
      ? [
          {
            kind: "remove_origins",
            origin_ids: snapshot.changedOrigins.map(({ after }) => after.id),
          } satisfies GraphCommand,
        ]
      : []),
    // After the cards: a held value forgets a card that is not there.
    ...[
      ...snapshot.changedOrigins.map(({ before }) => before),
      ...snapshot.origins,
    ].map((origin): GraphCommand => ({ kind: "add_origin", origin })),
    ...snapshot.edges.map((edge): GraphCommand => ({ kind: "add_edge", edge })),
    ...snapshot.bindings
      .filter(
        (binding) =>
          cardIds.has(binding.source_card_id) &&
          cardIds.has(binding.target_card_id),
      )
      .map((binding): GraphCommand => ({ kind: "upsert_binding", binding })),
  ];

  return {
    commands,
    restored: {
      nodeIds: snapshot.nodes.map(({ id }) => id),
      cardIds: snapshot.cards.map(({ id }) => id),
      noteIds: snapshot.notes.map(({ id }) => id),
      graphIds: snapshot.graphs.map(({ id }) => id),
    },
  };
}

/** Undo never takes a member away from a Graph a collaborator put it in. */
function looseMembers(
  document: AuthoredGraphDocument,
  ids: readonly string[] = [],
): readonly CanvasMemberRef[] {
  const loose = new Set(
    [...document.nodes, ...document.cards, ...document.notes]
      .filter((item) => !item.graph_id)
      .map(({ id }) => id),
  );
  return canvasMemberRefs(
    document,
    ids.filter((id) => loose.has(id)),
  );
}

/** The delete notices a canvas delete can report. */
export type DeleteNoticeKind =
  | "notice.unlinkedSnapshot"
  | "notice.removedEmptyPreview"
  | "notice.deleted"
  | "notice.deletedPipes"
  | "notice.ungrouped";

/**
 * What one delete is really telling the person, so the toast never claims a
 * deletion that did not happen. Unlinking a preview that had something to show
 * kept it; a preview with nothing to show and nothing reading it went with its
 * link; a frame that went on its own left its steps; anything else is the
 * deletion the person asked for.
 */
export function deleteNoticeFor(
  snapshot: DeleteSnapshot,
  cardIds: readonly string[],
): { readonly kind: DeleteNoticeKind; readonly count: number } {
  if (
    snapshot.cardCount === 0 &&
    snapshot.changedCards.length > 0 &&
    snapshot.edges.length === 0 &&
    snapshot.origins.length === 0 &&
    snapshot.changedOrigins.length === 0
  ) {
    return {
      kind: "notice.unlinkedSnapshot",
      count: snapshot.changedCards.length,
    };
  }
  if (
    snapshot.graphs.length > 0 &&
    snapshot.cardCount === snapshot.graphs.length &&
    [...snapshot.freedMembers.values()].some((members) => members.length > 0)
  ) {
    return { kind: "notice.ungrouped", count: snapshot.graphs.length };
  }
  if (
    cardIds.length === 0 &&
    snapshot.cards.length > 0 &&
    snapshot.nodes.length === 0 &&
    snapshot.notes.length === 0
  ) {
    return {
      kind: "notice.removedEmptyPreview",
      count: snapshot.cards.length,
    };
  }
  return snapshot.cardCount > 0
    ? { kind: "notice.deleted", count: snapshot.cardCount }
    : { kind: "notice.deletedPipes", count: snapshot.pipeCount };
}
