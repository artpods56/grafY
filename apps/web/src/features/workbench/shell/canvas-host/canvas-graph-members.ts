import type { ArtifactCardCanvasState } from "../../artifacts/card-presentation";
import type { NoteNode } from "../../authoring/annotations";
import { withoutPresentationSelection } from "../../authoring/workbench-canvas-selection";
import { frameCardId } from "../../cell-canvas/graph-frame-cards";
import type { CellGraph } from "../../cell-canvas/cell-model";
import type { CanvasGraphGroup } from "../panels/steps/canvas-graphs";

/** Place a note and hand it the selection. */
export function placeNote(
  current: ArtifactCardCanvasState,
  note: NoteNode,
): ArtifactCardCanvasState {
  const cleared = withoutPresentationSelection(current);
  return {
    ...cleared,
    notes: [...cleared.notes, note],
  };
}

export function groupCards(group: CanvasGraphGroup): readonly string[] {
  const ids = group.memberIds ?? group.nodeIds;
  return group.kind === "named" ? [frameCardId(group.id), ...ids] : ids;
}

/** Filtering only the rendered cards keeps the document and dependency edges intact. */
export function visibleCanvasGraph(
  graph: CellGraph,
  groups: readonly CanvasGraphGroup[],
  hidden: ReadonlySet<string>,
): CellGraph {
  if (!hidden.size) return graph;
  const omit = new Set(
    groups.filter((group) => hidden.has(group.id)).flatMap(groupCards),
  );
  const cards = graph.cards.filter(
    (card) => !omit.has(card.originSource?.targetCardId ?? card.id),
  );
  if (cards.length === graph.cards.length) return graph;
  const ids = new Set(cards.map(({ id }) => id));
  return {
    cards,
    pipes: graph.pipes.filter(
      ({ sourceCardId, targetCardId }) =>
        ids.has(sourceCardId) && ids.has(targetCardId),
    ),
  };
}
