import type { ArtifactOriginEdge } from "../../artifacts/artifact-origin-edge";
import { originBelongsToCard } from "../../artifacts/artifact-card";
import type { ArtifactViewerBinding } from "../../artifacts/artifact-interactions";
import type {
  ArtifactViewerCanvasState,
  ArtifactViewerEdge,
  ArtifactViewerNode,
  CanvasWorkflowNode,
} from "../../artifacts/artifact-viewer";
import {
  withViewerArtifactRefs,
  withoutAnnotation,
  withoutViewer,
  withoutViewerEdgesFromNodes,
} from "../../artifacts/artifact-viewer-edits";
import { changeOriginCardReferences } from "../../artifacts/origin-card-commands";
import type { AnnotationNode } from "../../authoring/annotations";
import {
  applyGraphCommandNormalized,
  type AuthoredGraphAgent,
  type AuthoredGraphDocument,
  type AuthoredGraphEdge,
  type AuthoredGraphNode,
  type AuthoredGraphOrigin,
  type GraphCommand,
} from "../../authoring/graph-document";
import { partitionCellRemovals } from "../workbench-cell-canvas";

/**
 * Undo for a delete: a snapshot of what one delete batch removed, taken from the
 * head before it, and the batch that puts it back. Pure.
 *
 * Nothing here is a document-wide undo. The snapshot holds the removed nodes,
 * pipes, origins, Agents, cards, notes and card wiring, plus the state the delete
 * left its surviving neighbours in — including a card that kept its place but had
 * its shown output frozen onto it by an unlink. Undo re-adds the removed things
 * with the same ids, and only while everything is "still as we left them": no
 * removed id has come back, and no neighbour or rewritten card has changed since
 * (a peer's move does not count; a peer's edit does).
 */

/** The canvas as the room holds it: the authored document and its presentation. */
export interface CanvasHead {
  readonly document: AuthoredGraphDocument;
  readonly presentation: ArtifactViewerCanvasState;
}

export interface DeleteSnapshot {
  /** Cards removed: steps, Agents, artifact cards and notes. */
  readonly cardCount: number;
  /** Pipes removed on their own or with a card. */
  readonly pipeCount: number;
  readonly nodes: readonly AuthoredGraphNode[];
  readonly edges: readonly AuthoredGraphEdge[];
  readonly origins: readonly AuthoredGraphOrigin[];
  readonly agents: readonly AuthoredGraphAgent[];
  /** Origins the delete rewrote rather than removed (a card's share of a value). */
  readonly changedOrigins: readonly {
    readonly before: AuthoredGraphOrigin;
    readonly after: AuthoredGraphOrigin;
  }[];
  /** Surviving steps a removed pipe or origin touched, as the delete left them. */
  readonly neighbours: readonly AuthoredGraphNode[];
  readonly viewers: readonly ArtifactViewerNode[];
  /** Surviving artifact cards whose data the delete rewrote (e.g. frozen snapshot on unlink). */
  readonly changedViewers: readonly {
    readonly before: ArtifactViewerNode;
    readonly after: ArtifactViewerNode;
  }[];
  readonly viewerEdges: readonly ArtifactViewerEdge[];
  readonly bindings: readonly ArtifactViewerBinding[];
  readonly annotations: readonly AnnotationNode[];
  /** Membership lost when a card was deleted but its named graph survived. */
  readonly memberships: ReadonlyMap<string, readonly string[]>;
}

/** What undo applies: graph commands (one room batch) and the presentation to commit. */
export interface UndoBatch {
  readonly commands: readonly GraphCommand[];
  /** The presentation with the removed cards back, or null when none were removed. */
  readonly presentation: ArtifactViewerCanvasState | null;
  /** The restored cards, for the selection. */
  readonly restored: {
    readonly nodeIds: readonly string[];
    readonly agentIds: readonly string[];
    readonly viewerIds: readonly string[];
    readonly annotationIds: readonly string[];
  };
}

/**
 * The head a delete of `cardIds` and `pipeIds` leaves, computed the way
 * `removeCellElements` applies it: the graph commands, the origins a removed
 * artifact card carried, then the cards, notes and card wiring.
 */
export function headAfterDelete(
  head: CanvasHead,
  cardIds: readonly string[],
  pipeIds: readonly string[],
  originEdges: readonly Pick<
    ArtifactOriginEdge,
    "id" | "source" | "target" | "data"
  >[] = [],
  nodes: readonly CanvasWorkflowNode[] = [],
): CanvasHead {
  const removals = partitionCellRemovals(
    cardIds,
    pipeIds,
    head.document,
    head.presentation,
    originEdges,
    nodes,
  );
  let document = head.document;
  for (const command of removals.graphCommands) {
    document = applyGraphCommandNormalized(document, command);
  }
  const removedViewers = head.presentation.nodes.filter((node) =>
    removals.removedViewerIds.includes(node.id),
  );
  const removedViewerIds = new Set(removedViewers.map((node) => node.id));
  for (const origin of document.origins) {
    if (
      !removedViewers.some((card) =>
        originBelongsToCard(origin, card.id, card.data.artifactRef),
      )
    ) {
      continue;
    }
    for (const command of changeOriginCardReferences(
      origin,
      removedViewerIds,
    )) {
      document = applyGraphCommandNormalized(document, command);
    }
  }
  let presentation = head.presentation;
  for (const id of removals.removedViewerIds) {
    presentation = withoutViewer(presentation, id);
  }
  for (const id of removals.removedAnnotationIds) {
    presentation = withoutAnnotation(presentation, id);
  }
  const removedEdges = new Set(removals.removedViewerEdgeIds);
  if (removedEdges.size) {
    presentation = {
      ...presentation,
      edges: presentation.edges.filter((edge) => !removedEdges.has(edge.id)),
    };
  }
  presentation = withoutViewerEdgesFromNodes(
    presentation,
    removals.removedWorkflowNodeIds,
  );
  presentation = withViewerArtifactRefs(
    presentation,
    removals.frozenViewers.map(({ id, artifactRef }) => ({
      nodeId: id,
      artifactRef,
    })),
  );
  return { document, presentation };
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
  const { position: _position, ...rest } = node as AuthoredGraphNode & {
    position?: unknown;
  };
  return rest;
}

/**
 * What a delete removed, from the head before it and the head it left. Null
 * when it removed nothing.
 */
export function snapshotDelete(
  before: CanvasHead,
  after: CanvasHead,
): DeleteSnapshot | null {
  const nodes = missingFrom(before.document.nodes, after.document.nodes);
  const edges = missingFrom(before.document.edges, after.document.edges);
  const origins = missingFrom(before.document.origins, after.document.origins);
  const agents = missingFrom(before.document.agents, after.document.agents);
  const viewers = missingFrom(
    before.presentation.nodes,
    after.presentation.nodes,
  );
  const viewerEdges = missingFrom(
    before.presentation.edges,
    after.presentation.edges,
  );
  const bindings = missingFrom(
    before.presentation.bindings,
    after.presentation.bindings,
  );
  const annotations = missingFrom(
    before.presentation.annotations,
    after.presentation.annotations,
  );
  const removed = new Set(
    [...nodes, ...agents, ...viewers, ...annotations].map(({ id }) => id),
  );
  const memberships = new Map<string, readonly string[]>();
  for (const { id, data } of before.presentation.annotations) {
    if (removed.has(id) || !data.memberIds) continue;
    const lost = data.memberIds.filter((member) => removed.has(member));
    if (lost.length) memberships.set(id, lost);
  }

  const afterOrigins = byId(after.document.origins);
  const changedOrigins = before.document.origins.flatMap((origin) => {
    const next = afterOrigins.get(origin.id);
    return next && !sameValue(origin, next)
      ? [{ before: origin, after: next }]
      : [];
  });

  // A surviving card the delete rewrote, which is an unlink freezing the output
  // it showed. Where a card sits is presentation of its own, so a move is not a
  // rewrite; its data is what Undo has to put back.
  const afterViewers = byId(after.presentation.nodes);
  const changedViewers = before.presentation.nodes.flatMap((node) => {
    const next = afterViewers.get(node.id);
    return next && !sameValue(node.data, next.data)
      ? [{ before: node, after: next }]
      : [];
  });

  const afterNodes = byId(after.document.nodes);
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

  const cardCount =
    nodes.length + agents.length + viewers.length + annotations.length;
  const pipeCount = edges.length + viewerEdges.length;
  if (
    cardCount === 0 &&
    pipeCount === 0 &&
    origins.length === 0 &&
    changedOrigins.length === 0 &&
    changedViewers.length === 0 &&
    bindings.length === 0
  ) {
    return null;
  }
  return {
    cardCount,
    pipeCount,
    nodes,
    edges,
    origins,
    agents,
    changedOrigins,
    neighbours,
    viewers,
    changedViewers,
    viewerEdges,
    bindings,
    annotations,
    memberships,
  };
}

/** True when any id the snapshot removed is in use again. */
function idReused(snapshot: DeleteSnapshot, head: CanvasHead): boolean {
  const taken = (
    removed: readonly { readonly id: string }[],
    present: readonly { readonly id: string }[],
  ) => {
    const ids = new Set(present.map((item) => item.id));
    return removed.some((item) => ids.has(item.id));
  };
  return (
    taken(snapshot.nodes, head.document.nodes) ||
    taken(snapshot.edges, head.document.edges) ||
    taken(snapshot.origins, head.document.origins) ||
    taken(snapshot.agents, head.document.agents) ||
    taken(snapshot.viewers, head.presentation.nodes) ||
    taken(snapshot.viewerEdges, head.presentation.edges) ||
    taken(snapshot.bindings, head.presentation.bindings) ||
    taken(snapshot.annotations, head.presentation.annotations)
  );
}

/** True when a neighbour, a rewritten origin or a frozen card is no longer as the delete left it. */
function neighbourChanged(snapshot: DeleteSnapshot, head: CanvasHead): boolean {
  const nodes = byId(head.document.nodes);
  for (const neighbour of snapshot.neighbours) {
    const now = nodes.get(neighbour.id);
    if (!now || !sameValue(withoutPlace(now), withoutPlace(neighbour))) {
      return true;
    }
  }
  const origins = byId(head.document.origins);
  for (const { after } of snapshot.changedOrigins) {
    const now = origins.get(after.id);
    if (!now || !sameValue(now, after)) return true;
  }
  const viewers = byId(head.presentation.nodes);
  for (const { after } of snapshot.changedViewers) {
    const now = viewers.get(after.id);
    // A card dragged somewhere else is still the card this delete left; one
    // whose contents someone changed is not, and its snapshot is no longer ours.
    if (!now || !sameValue(now.data, after.data)) return true;
  }
  return false;
}

function inputSlotKey(
  toNode: string,
  toPort: string,
  toPlug?: string | null,
): string {
  return JSON.stringify([toNode, toPort, toPlug ?? null]);
}

/** True when a slot a removed origin or enabled edge wants to refill is already taken. */
function slotOccupied(snapshot: DeleteSnapshot, head: CanvasHead): boolean {
  const replacedOriginIds = new Set(
    snapshot.changedOrigins.map(({ after }) => after.id),
  );
  const occupied = new Set<string>();
  for (const edge of head.document.edges) {
    if (edge.enabled === false) continue;
    occupied.add(inputSlotKey(edge.to_node, edge.to_port, edge.to_plug));
  }
  for (const origin of head.document.origins) {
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
  head: CanvasHead,
): UndoBatch | null {
  if (
    idReused(snapshot, head) ||
    neighbourChanged(snapshot, head) ||
    slotOccupied(snapshot, head)
  ) {
    return null;
  }

  const commands: GraphCommand[] = [
    ...snapshot.agents.map((agent): GraphCommand => ({
      kind: "add_agent",
      agent,
    })),
    ...snapshot.nodes.map((node): GraphCommand => ({ kind: "add_node", node })),
    ...(snapshot.changedOrigins.length
      ? [
          {
            kind: "remove_origins",
            origin_ids: snapshot.changedOrigins.map(({ after }) => after.id),
          } satisfies GraphCommand,
        ]
      : []),
    ...[
      ...snapshot.changedOrigins.map(({ before }) => before),
      ...snapshot.origins,
    ].map((origin): GraphCommand => ({ kind: "add_origin", origin })),
    ...snapshot.edges.map((edge): GraphCommand => ({ kind: "add_edge", edge })),
  ];

  const restoresPresentation =
    snapshot.memberships.size +
      snapshot.viewers.length +
      snapshot.viewerEdges.length +
      snapshot.changedViewers.length +
      snapshot.bindings.length +
      snapshot.annotations.length >
    0;
  // The cards an unlink froze go back to what they held before — their own
  // artifacts, or none — and the restored link above shows the live output
  // again. Where a person moved one since is left where they put it.
  const frozenBack = new Map(
    snapshot.changedViewers.map(({ before, after }) => [after.id, before]),
  );
  const presentation = restoresPresentation
    ? {
        ...head.presentation,
        nodes: [
          ...head.presentation.nodes.map((node) => {
            const before = frozenBack.get(node.id);
            return before ? { ...node, data: before.data } : node;
          }),
          ...snapshot.viewers.map((node) => ({ ...node, selected: false })),
        ],
        edges: [...head.presentation.edges, ...snapshot.viewerEdges],
        bindings: [...head.presentation.bindings, ...snapshot.bindings],
        annotations: restoreMemberships(snapshot, head),
      }
    : null;

  return {
    commands,
    presentation,
    restored: {
      nodeIds: snapshot.nodes.map((node) => node.id),
      agentIds: snapshot.agents.map((agent) => agent.id),
      viewerIds: snapshot.viewers.map((node) => node.id),
      annotationIds: snapshot.annotations.map((node) => node.id),
    },
  };
}

/** Undo never takes a member away from a graph a collaborator assigned it to. */
function restoreMemberships(snapshot: DeleteSnapshot, head: CanvasHead) {
  const owners = new Set(
    head.presentation.annotations.flatMap((a) => a.data.memberIds ?? []),
  );
  const present = new Set(
    [
      ...head.document.nodes,
      ...head.document.agents,
      ...head.presentation.nodes,
      ...head.presentation.annotations,
      ...snapshot.nodes,
      ...snapshot.agents,
      ...snapshot.viewers,
      ...snapshot.annotations,
    ].map(({ id }) => id),
  );
  const available = (id: string) => present.has(id) && !owners.has(id);
  const kept = head.presentation.annotations.map((frame) => {
    const lost = snapshot.memberships.get(frame.id)?.filter(available);
    if (frame.data.kind !== "section" || !lost?.length) return frame;
    return {
      ...frame,
      data: {
        ...frame.data,
        memberIds: [...(frame.data.memberIds ?? []), ...lost],
      },
    };
  });
  const restored = snapshot.annotations.map((node) => ({
    ...node,
    selected: false,
    data: node.data.memberIds
      ? { ...node.data, memberIds: node.data.memberIds.filter(available) }
      : node.data,
  }));
  return [...kept, ...restored];
}

/** The delete notices a canvas delete can report. */
export type DeleteNoticeKind =
  | "notice.unlinkedSnapshot"
  | "notice.removedEmptyPreview"
  | "notice.deleted"
  | "notice.deletedPipes";

/**
 * What one delete is really telling the person, so the toast never claims a
 * deletion that did not happen. Unlinking a preview that had something to show
 * kept it; a preview with nothing to show and nothing reading it went with its
 * link; anything else is the deletion the person asked for.
 */
export function deleteNoticeFor(
  snapshot: DeleteSnapshot,
  cardIds: readonly string[],
): { readonly kind: DeleteNoticeKind; readonly count: number } {
  if (
    snapshot.cardCount === 0 &&
    snapshot.changedViewers.length > 0 &&
    snapshot.edges.length === 0 &&
    snapshot.origins.length === 0 &&
    snapshot.changedOrigins.length === 0
  ) {
    return {
      kind: "notice.unlinkedSnapshot",
      count: snapshot.changedViewers.length,
    };
  }
  if (
    cardIds.length === 0 &&
    snapshot.viewers.length > 0 &&
    snapshot.nodes.length === 0 &&
    snapshot.agents.length === 0 &&
    snapshot.annotations.length === 0
  ) {
    return {
      kind: "notice.removedEmptyPreview",
      count: snapshot.viewers.length,
    };
  }
  return snapshot.cardCount > 0
    ? { kind: "notice.deleted", count: snapshot.cardCount }
    : { kind: "notice.deletedPipes", count: snapshot.pipeCount };
}
