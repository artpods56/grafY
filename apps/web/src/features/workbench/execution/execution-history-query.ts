/**
 * Query layer for the Runs panel: the SWR keys and their loaders. Nothing here
 * knows how a run is displayed.
 *
 * A Run is a demand for freshness on named node instances of a canvas (ADR
 * 0020, 0041), so the panel reads the Project's Runs and nothing else: there is no
 * execution history route and no per-execution detail. `GET /projects/{id}/runs`
 * answers newest first, a page at a time: those asked of one Graph with `graph_id`, and the
 * older ones after the last Run read with `before` (B1).
 */

import { type RunList } from "@/lib/api";
import { listRuns } from "@/lib/api/runs";

/** How many Runs the route answers per page. */
export const RUNS_PAGE_SIZE = 50;

export type ProjectRunsKey = readonly [
  "project-runs",
  string,
  string,
  /** Only the Runs asked of this Graph; null for every Run of the Project. */
  string | null,
  /** The last Run of the page before; null for the newest page. */
  string | null,
];

/** `null` with no Project: the Run list belongs to a Project, so there is nothing to ask for. */
export function projectRunsKey(
  workspaceId: string,
  projectId: string | null | undefined,
  graphId: string | null = null,
  before: string | null = null,
): ProjectRunsKey | null {
  return projectId
    ? ["project-runs", workspaceId, projectId, graphId, before]
    : null;
}

/**
 * The `useSWRInfinite` key of page `index`: the next page starts after the
 * previous one's last Run, and a short page is the end.
 */
export function projectRunsPageKey(
  workspaceId: string,
  projectId: string | null | undefined,
  graphId: string | null,
) {
  return (index: number, previous: RunList | null): ProjectRunsKey | null => {
    if (index === 0) return projectRunsKey(workspaceId, projectId, graphId);
    const last = previous?.runs.at(-1);
    if (!previous || previous.runs.length < RUNS_PAGE_SIZE || !last) {
      return null;
    }
    return projectRunsKey(workspaceId, projectId, graphId, last.id);
  };
}

export async function loadProjectRuns([
  ,
  workspaceId,
  projectId,
  graphId,
  before,
]: ProjectRunsKey): Promise<RunList> {
  return listRuns(workspaceId, projectId, {
    ...(graphId ? { graphId } : {}),
    ...(before ? { before } : {}),
  });
}
