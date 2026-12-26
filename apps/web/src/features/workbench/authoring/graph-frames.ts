import type {
  CanvasCard,
  CanvasGraph,
  CanvasMemberKind,
  CanvasNode,
  CanvasNote,
  CanvasPoint,
} from "@/lib/api";

/**
 * A Graph is a frame around the steps, cards and notes that name it in
 * `graph_id` (ADR 0041). The frame follows its members, and an empty one keeps
 * the corner the document stores for it. Core has the same numbers in
 * `grafy_core/layout/model.py`.
 */

/** Space between a frame and the members inside it, on every side. */
export const FRAME_PADDING = 50;
/** The band above the members that holds the Graph's name. */
export const FRAME_HEADER = 25;

/** The parts of a canvas that can stand inside a frame. */
export interface CanvasMembers {
  readonly nodes: readonly CanvasNode[];
  readonly cards: readonly CanvasCard[];
  readonly notes: readonly CanvasNote[];
}

export interface CanvasMemberRef {
  readonly kind: CanvasMemberKind;
  readonly id: string;
}

/** What stands in one Graph, in document order. */
export function graphMembers(
  canvas: CanvasMembers,
  graphId: string,
): CanvasMembers {
  return {
    nodes: canvas.nodes.filter((node) => node.graph_id === graphId),
    cards: canvas.cards.filter((card) => card.graph_id === graphId),
    notes: canvas.notes.filter((note) => note.graph_id === graphId),
  };
}

export function graphMemberIds(
  canvas: CanvasMembers,
  graphId: string,
): string[] {
  const { nodes, cards, notes } = graphMembers(canvas, graphId);
  return [...nodes, ...cards, ...notes].map((member) => member.id);
}

/** The top-left corner of the frame around these members, or null for none. */
export function frameCorner(members: CanvasMembers): CanvasPoint | null {
  const positions = [...members.nodes, ...members.cards, ...members.notes].map(
    (member) => member.position,
  );
  if (positions.length === 0) return null;
  let { x, y } = positions[0]!;
  for (const position of positions) {
    x = Math.min(x, position.x);
    y = Math.min(y, position.y);
  }
  return { x: x - FRAME_PADDING, y: y - FRAME_PADDING - FRAME_HEADER };
}

/**
 * The frames after an edit moved members from `before` to `after`. A Graph that
 * lost its last member keeps its frame where it stood.
 */
export function framesAfterEdit(
  graphs: readonly CanvasGraph[],
  before: CanvasMembers,
  after: CanvasMembers,
): readonly CanvasGraph[] {
  const occupied = new Set<string | null | undefined>();
  for (const { graph_id } of [...after.nodes, ...after.cards, ...after.notes])
    occupied.add(graph_id);
  let changed = false;
  const next = graphs.map((graph) => {
    if (occupied.has(graph.id)) return graph;
    const corner = frameCorner(graphMembers(before, graph.id));
    if (!corner) return graph;
    changed = true;
    return { ...graph, empty_position: corner };
  });
  return changed ? next : graphs;
}
