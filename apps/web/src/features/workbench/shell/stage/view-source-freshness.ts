import type { WorkflowEdge } from "../../authoring/types";
import type { ArtifactViewerEdge } from "../../artifacts/artifact-viewer";
import type { RunInstanceFacts } from "../run/run-button-model";
import { staleReason, type SavedCause } from "../run/run-freshness-model";
import { DECISION_ITEMS_PORT, DECISION_CANDIDATES_PORT } from "./stage-sources";
import type { StageView } from "./stage-types";

/** Show changes to data that the reader sees. Saving a decision can mark the
 * queue's own outputs stale without changing the table under review. */
export function hasNewerSources(
  view: StageView,
  edges: readonly Pick<
    WorkflowEdge,
    "target" | "source" | "targetPort" | "data"
  >[],
  links: readonly Pick<ArtifactViewerEdge, "source" | "target">[],
  states: Readonly<Record<string, RunInstanceFacts>>,
  saved: ReadonlyMap<string, SavedCause>,
): boolean {
  const changed = (id: string) => {
    const reason = staleReason(states[id], saved.get(id));
    return reason === "changed" || reason === "corrections";
  };
  const queueChanged = (id: string) =>
    edges.some(
      (edge) =>
        edge.target === id &&
        edge.data?.enabled !== false &&
        (edge.targetPort === DECISION_ITEMS_PORT ||
          edge.targetPort === DECISION_CANDIDATES_PORT) &&
        changed(edge.source),
    );
  const coordinator = view.coordinator;
  if (
    coordinator?.kind === "decision-queue" &&
    queueChanged(coordinator.nodeId)
  )
    return true;
  if (
    coordinator?.kind === "sequence-review" &&
    !coordinator.history &&
    changed(coordinator.nodeId)
  )
    return true;
  for (const { source } of Object.values(view.panes)) {
    if (source.kind === "decision-queue" && queueChanged(source.nodeId))
      return true;
    if (source.kind === "output" && !source.historyId && changed(source.nodeId))
      return true;
    if (
      source.kind === "card" &&
      links.some(
        (link) => link.target === source.cardId && changed(link.source),
      )
    )
      return true;
  }
  return false;
}
