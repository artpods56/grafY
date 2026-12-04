import { t } from "@/lib/i18n";
import type { GraphPresentation } from "../artifacts/artifact-viewer";
import type { AuthoredGraphDocument } from "../authoring/graph-document";

/** A new Project's name until someone names it (`project.untitled`). */
export const NEW_GRAPH_NAME = t("project.untitled");

/** The first Graph of a new Project (`graph.main`). */
export const FIRST_GRAPH_NAME = t("graph.main");

interface SavedGraphDirtinessInput {
  readonly document: AuthoredGraphDocument;
  readonly presentation: GraphPresentation;
  readonly hasActiveGraph: boolean;
  readonly hasUnsyncedRoomEdits: boolean;
  readonly hasPendingRoomCommands: boolean;
  readonly saving: boolean;
  readonly openingGraphId: string | null;
  readonly deletingGraphId: string | null;
}

export function savedGraphDirtiness(input: SavedGraphDirtinessInput) {
  const hasUnsavedDraft =
    input.document.nodes.length > 0 ||
    input.document.edges.length > 0 ||
    input.document.origins.length > 0 ||
    (input.document.agents?.length ?? 0) > 0 ||
    input.presentation.viewers.length > 0 ||
    input.presentation.links.length > 0 ||
    input.presentation.bindings.length > 0 ||
    input.presentation.annotations.length > 0 ||
    input.document.name.trim() !== NEW_GRAPH_NAME;

  const isDirty = input.hasActiveGraph
    ? input.hasUnsyncedRoomEdits || input.hasPendingRoomCommands
    : hasUnsavedDraft;

  return {
    hasUnsavedDraft,
    isDirty,
    workAtRisk: isDirty,
    persistenceOperationBusy: Boolean(
      input.saving || input.openingGraphId || input.deletingGraphId,
    ),
  };
}
