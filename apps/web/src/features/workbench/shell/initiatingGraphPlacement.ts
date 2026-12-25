/**
 * Where an upload or a sample was started.
 *
 * `/projects/new` is an unsaved draft and has no graph id. A saved Project is
 * the project id together with the open graph: Workbench stays mounted across
 * Project switches, and two Projects can both call their graph "main".
 */
export type CanvasPlacementTarget =
  | { readonly kind: "draft"; readonly sessionId: string }
  | {
      readonly kind: "saved";
      readonly projectId: string;
      readonly graphId: string;
      /** The draft that this Project was saved from, while it is still open. */
      readonly adoptedDraftSessionId?: string;
    };

export function canvasPlacementTarget(input: {
  projectId: string | null;
  graphId: string | null;
  draftSessionId: string;
  createdFromDraftProjectId?: string | null;
}): CanvasPlacementTarget | null {
  if (input.projectId === null) {
    return { kind: "draft", sessionId: input.draftSessionId };
  }
  if (input.graphId === null) return null;
  const saved = {
    kind: "saved",
    projectId: input.projectId,
    graphId: input.graphId,
  } as const;
  if (input.createdFromDraftProjectId !== input.projectId) return saved;
  return { ...saved, adoptedDraftSessionId: input.draftSessionId };
}

/** Returning to `/projects/new` from a saved Project starts a new draft. */
export function advanceDraftSession(
  previousProjectId: string | null,
  projectId: string | null,
  session: number,
): number {
  if (projectId === null && previousProjectId !== null) return session + 1;
  return session;
}

/** Place only while authoring is on and the canvas is still the one that started the request. */
export function mayPlaceOnInitiatingCanvas(input: {
  authoringEnabled: boolean;
  active: CanvasPlacementTarget | null;
  initiating: CanvasPlacementTarget | null;
}): boolean {
  if (
    !input.authoringEnabled ||
    input.active === null ||
    input.initiating === null
  ) {
    return false;
  }
  return sameCanvasTarget(input.active, input.initiating);
}

function sameCanvasTarget(
  active: CanvasPlacementTarget,
  initiating: CanvasPlacementTarget,
): boolean {
  if (initiating.kind === "draft") {
    // Saving a draft moves its canvas to a Project without changing the canvas.
    if (active.kind === "saved") {
      return active.adoptedDraftSessionId === initiating.sessionId;
    }
    return active.sessionId === initiating.sessionId;
  }
  return (
    active.kind === "saved" &&
    active.projectId === initiating.projectId &&
    active.graphId === initiating.graphId
  );
}
