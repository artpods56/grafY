import type { ArtifactViewerCanvasState } from "../../artifacts/artifact-viewer";
import type { AnnotationNode } from "../../authoring/annotations";
import { withoutPresentationSelection } from "../../authoring/workbench-canvas-selection";
import type { CellGraph } from "../../cell-canvas/cell-model";
import type { CanvasGraphGroup } from "../panels/steps/canvas-graphs";

/** Moving a selection between graphs writes the two boundaries together. */
export function changeGraphMembers(
  annotations: readonly AnnotationNode[],
  target: string,
  ids: readonly string[],
  action: "add" | "remove",
): AnnotationNode[] {
  const frames = new Set(
    annotations.filter((a) => a.data.kind === "section").map((a) => a.id),
  );
  const chosen = new Set(ids.filter((id) => !frames.has(id)));
  if (!frames.has(target) || !chosen.size) return [...annotations];
  return annotations.map((annotation) => {
    if (annotation.data.kind !== "section") return annotation;
    const here = annotation.id === target;
    if (!here && action === "remove") return annotation;
    const previous = annotation.data.memberIds ?? [];
    const memberIds =
      here && action === "add"
        ? [...new Set([...previous, ...chosen])]
        : previous.filter((id) => !chosen.has(id));
    if (previous.length === memberIds.length) return annotation;
    return { ...annotation, data: { ...annotation.data, memberIds } };
  });
}

export function placeAnnotation(
  current: ArtifactViewerCanvasState,
  annotation: AnnotationNode,
  selectedIds: readonly string[],
): ArtifactViewerCanvasState {
  const cleared = withoutPresentationSelection(current);
  const annotations = [...cleared.annotations, annotation];
  return {
    ...cleared,
    annotations:
      annotation.data.kind === "section"
        ? changeGraphMembers(annotations, annotation.id, selectedIds, "add")
        : annotations,
  };
}

export function groupCards(group: CanvasGraphGroup): readonly string[] {
  const ids = group.memberIds ?? group.nodeIds;
  return group.kind === "named" ? [group.id, ...ids] : ids;
}

/** Filtering only the rendered cards keeps the document and dependency edges intact. */
export function visibleCanvasGraph(
  graph: CellGraph,
  groups: readonly CanvasGraphGroup[],
  hidden: ReadonlySet<string>,
  isolated: string | null,
): CellGraph {
  if (!hidden.size && !isolated) return graph;
  const only = groups.find((group) => group.id === isolated);
  const keep = only ? new Set(groupCards(only)) : null;
  const omit = new Set(
    groups.filter((group) => hidden.has(group.id)).flatMap(groupCards),
  );
  const cards = graph.cards.filter(
    (card) => (!keep || keep.has(card.id)) && !omit.has(card.id),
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
