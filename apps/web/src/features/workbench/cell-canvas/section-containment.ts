import type { CellCardSurfaceData } from "./cell-contracts";
import type { CellCardModel } from "./cell-model";

/**
 * A named graph carries its explicit members and nothing else. Where a card
 * sits relative to the frame never adds it to the graph or takes it out.
 */

type Surfaces = Readonly<Record<string, CellCardSurfaceData>>;

export function isAnnotationCard(cardId: string, surfaces: Surfaces): boolean {
  return surfaces[cardId]?.kind === "annotation";
}

export function isSectionCard(cardId: string, surfaces: Surfaces): boolean {
  const surface = surfaces[cardId];
  return surface?.kind === "annotation" && surface.variant === "section";
}

/** `ids` plus the members, present on this canvas, of each section among them. */
export function withSectionMembers(
  ids: ReadonlySet<string>,
  cards: readonly Pick<CellCardModel, "id">[],
  surfaces: Surfaces,
): ReadonlySet<string> {
  const members = new Set<string>();
  for (const id of ids) {
    const surface = surfaces[id];
    if (surface?.kind !== "annotation" || surface.variant !== "section")
      continue;
    for (const member of surface.memberIds ?? []) members.add(member);
  }
  const all = new Set(ids);
  if (!members.size) return all;
  for (const { id } of cards) {
    // A frame is never a member of another frame.
    if (members.has(id) && !isSectionCard(id, surfaces)) all.add(id);
  }
  return all;
}
