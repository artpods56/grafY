import type { ProjectRoomStatus } from "../../collaboration";

/** What the canvas shows before and instead of a Graph's cards. */
export type GraphLoadState = "loading" | "failed" | "ready";

/**
 * A Graph is loading until its document is on the canvas, so an empty canvas
 * always means an empty Graph. It has failed when what it waits for has
 * stopped trying: the step catalog, the Project's room, or an open request.
 */
export function graphLoadState({
  documentLoaded,
  catalogFailed,
  opening,
  openFailed,
  roomStatus,
}: {
  readonly documentLoaded: boolean;
  readonly catalogFailed: boolean;
  /** An open request is on its way. */
  readonly opening: boolean;
  readonly openFailed: boolean;
  /** Null for a Project that is not saved yet and has no room. */
  readonly roomStatus: ProjectRoomStatus | null;
}): GraphLoadState {
  if (documentLoaded) return "ready";
  if (catalogFailed || roomStatus === "stopped") return "failed";
  if (openFailed && !opening) return "failed";
  return "loading";
}
