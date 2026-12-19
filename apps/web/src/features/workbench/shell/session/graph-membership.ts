import type { NodeRegistry } from "@/lib/api";
import type {
  ArtifactViewerCanvasState,
  GraphPresentation,
} from "../../artifacts/artifact-viewer";
import {
  pruneGraphMembership,
  type AuthoredGraphDocument,
} from "../../authoring/graph-document";
import type { WorkbenchRoomCommandSync } from "../../authoring/workbench-authoring-commands";
import { cellGraphFromAuthoredDocument } from "../../cell-canvas/cell-document-adapter";
import { resolveSectionMembership } from "../../cell-canvas/section-containment";
import type { PresentationRoomSync } from "../../collaboration/useWorkbenchSyncReducer";

/** Project old sections onto the same card geometry the editable canvas uses. */
export function editableGraphPresentation(
  document: AuthoredGraphDocument,
  presentation: GraphPresentation,
  registry: NodeRegistry | undefined,
): GraphPresentation {
  const annotations = pruneGraphMembership(document, presentation);
  const legacy = annotations.some(
    (annotation) =>
      annotation.kind === "section" && annotation.member_ids == null,
  );
  if (!legacy || !registry) {
    return annotations === presentation.annotations
      ? presentation
      : { ...presentation, annotations };
  }
  const { graph, surfaceById } = cellGraphFromAuthoredDocument(
    document,
    registry,
    {
      presentation,
    },
  );
  const membership = resolveSectionMembership(graph.cards, surfaceById);
  return {
    ...presentation,
    annotations: annotations.map((annotation) =>
      annotation.kind === "section" && annotation.member_ids == null
        ? { ...annotation, member_ids: membership.get(annotation.id) ?? [] }
        : annotation,
    ),
  };
}

/**
 * A drag normally saves only coordinates. Persist inferred ownership before
 * the first local edit so reopening after a drag cannot move a card between
 * graphs. A full presentation edit already carries the inferred lists.
 */
export function createGraphMembershipEdits() {
  const authoring: { current: WorkbenchRoomCommandSync } = {
    current: { submitLocal: () => undefined },
  };
  const presentation: { current: PresentationRoomSync } = {
    current: {
      submitReplace: () => undefined,
      submitMove: () => undefined,
      submitMoveAnnotations: () => undefined,
    },
  };
  let pending: (() => ArtifactViewerCanvasState) | null = null;
  function persistMembership() {
    if (!pending) return;
    presentation.current.submitReplace(pending());
    pending = null;
  }
  const graphEdits: WorkbenchRoomCommandSync = {
    submitLocal(commands, before) {
      if (commands.length) persistMembership();
      authoring.current.submitLocal(commands, before);
    },
    get submitLocalTracked() {
      const submit = authoring.current.submitLocalTracked;
      if (!submit) return undefined;
      const tracked: typeof submit = (commands, before) => {
        if (commands.length) persistMembership();
        return submit(commands, before);
      };
      return tracked;
    },
  };
  const presentationEdits: PresentationRoomSync = {
    submitReplace(state) {
      presentation.current.submitReplace(state);
      pending = null;
    },
    submitMove(positions) {
      if (positions.length) persistMembership();
      presentation.current.submitMove(positions);
    },
    submitMoveAnnotations(positions) {
      if (positions.length) persistMembership();
      presentation.current.submitMoveAnnotations(positions);
    },
  };
  return {
    authoring,
    presentation,
    setPending(read: (() => ArtifactViewerCanvasState) | null) {
      pending = read;
    },
    graphEdits: { current: graphEdits },
    presentationEdits: { current: presentationEdits },
  };
}
