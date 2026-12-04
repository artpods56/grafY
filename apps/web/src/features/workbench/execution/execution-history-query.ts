/**
 * Query layer for the Runs panel: the SWR keys and their loaders. Nothing here
 * knows how a run is displayed.
 *
 * A Run is a demand for freshness on named node instances of one Graph (ADR
 * 0020), so the drawer reads the Project's Runs and nothing else: there is no
 * execution history route, no per-execution detail, and nothing to page
 * through — `GET /projects/{id}/runs` answers the whole list, newest first.
 */

import { listRuns, type RunList } from "@/lib/api";

export type ProjectRunsKey = readonly ["project-runs", string, string];

/** `null` with no Project: the Run list belongs to a Project, so there is nothing to ask for. */
export function projectRunsKey(
  workspaceId: string,
  projectId: string | null | undefined,
): ProjectRunsKey | null {
  return projectId ? ["project-runs", workspaceId, projectId] : null;
}

export async function loadProjectRuns([
  ,
  workspaceId,
  projectId,
]: ProjectRunsKey): Promise<RunList> {
  return listRuns(workspaceId, projectId);
}
