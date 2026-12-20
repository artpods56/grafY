import type { CellCardSurfaceData } from "./cell-contracts";
import type { CellPipeModel } from "./cell-model";

/** Hover traces a single route. Selection traces the immediate connections of
 * the held cards, including their members when a whole graph is selected. */
export function pipeEmphasis(
  pipes: readonly CellPipeModel[],
  surfaces: Readonly<Record<string, CellCardSurfaceData>>,
  selectedCards: ReadonlySet<string>,
  selectedPipes: ReadonlySet<string>,
  hovered: string | null,
  inspected: string | null,
  mutedCards?: ReadonlySet<string>,
) {
  const members = new Set(selectedCards);
  for (const id of selectedCards) {
    const surface = surfaces[id];
    if (surface?.kind !== "annotation") continue;
    for (const member of surface.memberIds ?? []) members.add(member);
  }
  const muted = new Set<string>();
  const highlighted = new Set<string>();
  const active = new Set<string>();
  for (const { id, sourceCardId, targetCardId } of pipes) {
    if (mutedCards?.has(sourceCardId) || mutedCards?.has(targetCardId)) {
      muted.add(id);
      continue;
    }
    if (id === hovered || id === inspected || selectedPipes.has(id))
      active.add(id);
    if (
      active.has(id) ||
      members.has(sourceCardId) ||
      members.has(targetCardId)
    ) {
      highlighted.add(id);
    }
  }
  if (hovered && active.has(hovered))
    return { muted, active, highlighted: new Set([hovered]) };
  return { muted, active, highlighted };
}
