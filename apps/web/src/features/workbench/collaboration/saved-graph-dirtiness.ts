import { t } from "@/lib/i18n";
import type { AuthoredGraphDocument } from "../authoring/graph-document";

/** A new Project's name until someone names it (`project.untitled`). */
export const NEW_GRAPH_NAME = t("project.untitled");

interface SavedGraphDirtinessInput {
  readonly document: AuthoredGraphDocument;
  readonly hasActiveGraph: boolean;
  readonly hasUnsyncedRoomEdits: boolean;
  readonly hasPendingRoomCommands: boolean;
  readonly saving: boolean;
  readonly openingGraphId: string | null;
  readonly deletingGraphId: string | null;
}

export function savedGraphDirtiness(input: SavedGraphDirtinessInput) {
  const { name, ...canvas } = input.document;
  const hasUnsavedDraft =
    name.trim() !== NEW_GRAPH_NAME ||
    Object.values(canvas).some((items) => items.length > 0);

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
