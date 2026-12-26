import type { CellCardSurfaceData } from "./cell-contracts";
import { frameCardId } from "./graph-frame-cards";
import type { CellCardModel, CellCoord, CellRect } from "./cell-model";

/**
 * What belongs to a Graph on the canvas, and what a drop does to that.
 *
 * A step, card or note names its Graph in `graph_id` (ADR 0041), and the frame
 * follows it. Carrying a card over the edge of a frame is how a person changes
 * that by hand.
 */

type Surfaces = Readonly<Record<string, CellCardSurfaceData>>;

/** Notes and frames lie under the cards: nothing collides or wires with them. */
export function isBackdropCard(cardId: string, surfaces: Surfaces): boolean {
  const kind = surfaces[cardId]?.kind;
  return kind === "annotation" || kind === "graph";
}

export function isGraphFrame(cardId: string, surfaces: Surfaces): boolean {
  return surfaces[cardId]?.kind === "graph";
}

/** `ids` plus the members, present on this canvas, of each frame among them. */
export function withGraphMembers(
  ids: ReadonlySet<string>,
  cards: readonly Pick<CellCardModel, "id">[],
  surfaces: Surfaces,
): ReadonlySet<string> {
  const members = new Set<string>();
  for (const id of ids) {
    const surface = surfaces[id];
    if (surface?.kind !== "graph") continue;
    for (const member of surface.memberIds) members.add(member);
  }
  const all = new Set(ids);
  for (const { id } of cards) {
    if (members.has(id)) all.add(id);
  }
  return all;
}

/** Cards that a drop takes into a Graph, or out of every Graph with null. */
export interface CellMembershipChange {
  readonly cardIds: readonly string[];
  readonly graphId: string | null;
}

export type CanAssignToGraph = (change: CellMembershipChange) => boolean;

export interface MembershipDrop {
  readonly cards: readonly CellCardModel[];
  readonly surfaces: Surfaces;
  /** Everything that moves, the members of a dragged frame included. */
  readonly movingIds: ReadonlySet<string>;
  /** The card under the pointer. Its centre says where the drop lands. */
  readonly anchorId: string;
  readonly delta: CellCoord;
  readonly canAssign?: CanAssignToGraph;
}

function contains(rect: CellRect, point: CellCoord): boolean {
  return (
    point.col >= rect.col &&
    point.col < rect.col + rect.widthCells &&
    point.row >= rect.row &&
    point.row < rect.row + rect.heightCells
  );
}

/**
 * The membership a drop would change, or null when it changes none.
 *
 * Frames count as they stood when the drag began. So a member can be moved about
 * its Graph, whose frame stretches to follow, and leaves once its centre is past
 * that edge. When every member of a Graph moves they never leave this way: the
 * frame goes along with them. A dragged frame joins nothing, since a Graph does
 * not nest in another, and a folded one is no place to drop things into.
 */
export function membershipAfterDrop({
  cards,
  surfaces,
  movingIds,
  anchorId,
  delta,
  canAssign,
}: MembershipDrop): CellMembershipChange | null {
  if ([...movingIds].some((id) => isGraphFrame(id, surfaces))) return null;
  const byId = new Map(cards.map((card) => [card.id, card]));
  const anchor = byId.get(anchorId);
  if (!anchor) return null;
  const centre = {
    col: anchor.col + delta.col + Math.floor(anchor.widthCells / 2),
    row: anchor.row + delta.row + Math.floor(anchor.heightCells / 2),
  };

  const owner = new Map<string, string>();
  /** The Graph whose frame the pointer's card would lie on, the topmost one. */
  let under: string | null = null;
  let leavesOwn = false;
  for (const card of cards) {
    const surface = surfaces[card.id];
    if (surface?.kind !== "graph") continue;
    const { graphId, memberIds } = surface;
    for (const id of memberIds) owner.set(id, graphId);
    const isFolded =
      memberIds.length > 0 && !memberIds.some((id) => byId.has(id));
    const isOver = !isFolded && contains(card, centre);
    if (memberIds.includes(anchorId)) {
      if (isOver) return null;
      leavesOwn = memberIds.some((id) => !movingIds.has(id));
    }
    if (isOver) under = graphId;
  }
  if (under === null && !leavesOwn) return null;

  const home = owner.get(anchorId) ?? null;
  const cardIds = [...movingIds].filter((id) => {
    if (!byId.has(id)) return false;
    const graphId = owner.get(id) ?? null;
    // Out of a Graph goes what was in it. What came from another stays there.
    return under === null ? graphId === home : graphId !== under;
  });
  if (!cardIds.length) return null;
  const change = { cardIds, graphId: under };
  return canAssign && !canAssign(change) ? null : change;
}

/** The members a frame is drawn around while `change` is about to happen. */
export function membersAfterChange(
  memberIds: readonly string[],
  frameId: string,
  change: CellMembershipChange | null,
): readonly string[] {
  if (!change) return memberIds;
  const moved = new Set(change.cardIds);
  const joins =
    change.graphId !== null && frameCardId(change.graphId) === frameId;
  if (joins)
    return [...memberIds.filter((id) => !moved.has(id)), ...change.cardIds];
  return memberIds.some((id) => moved.has(id))
    ? memberIds.filter((id) => !moved.has(id))
    : memberIds;
}
