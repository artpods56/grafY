import { request } from "./client";
import type {
  CallGraphToolRequest,
  CallNodeToolRequest,
  CallNodeToolResponse,
  InstanceHistory,
  InstanceKey,
  InstanceResult,
  InstanceResultsRequest,
  InstanceStateList,
  RunDetail,
  Run,
  RunList,
  StartedRun,
  StartRunRequest,
} from "./contract";
import { projectPath } from "./project-path";

// --- Runs ------------------------------------------------------------------
// A Run is a demand for freshness on named node instances, on a Graph, or on the
// whole canvas. It is started, listed, read and cancelled; it is never
// "executed" or "streamed".

function instanceQuery(
  nodeId: string,
  callPath: readonly string[] = [],
): URLSearchParams {
  const query = new URLSearchParams({ node_id: nodeId });
  for (const segment of callPath) query.append("call_path", segment);
  return query;
}

/**
 * Ask for steps to become fresh: `targets`, one Graph's steps, or, with neither,
 * the whole canvas. `skipped_node_ids` names the steps a whole-canvas Run cannot
 * reach because they belong to a Graph and wait for a caller's input.
 */
export function startRun(
  workspaceId: string,
  projectId: string,
  body: StartRunRequest,
) {
  return request<StartedRun>(
    "POST",
    projectPath(workspaceId, projectId, "/runs"),
    { body },
  );
}

/**
 * Compute one node with arguments and scalar config overrides.
 *
 * No Run is recorded. The node's live result stays where it is; the answer is
 * the stored fingerprint of the temporary copy.
 */
export function callNodeTool(
  workspaceId: string,
  projectId: string,
  nodeId: string,
  body: CallNodeToolRequest,
  signal?: AbortSignal,
) {
  return request<CallNodeToolResponse>(
    "POST",
    projectPath(
      workspaceId,
      projectId,
      `/nodes/${encodeURIComponent(nodeId)}/call`,
    ),
    { body, signal },
  );
}

/** Invoke a Graph through its public ports without placing a call node. */
export function callGraphTool(
  workspaceId: string,
  projectId: string,
  graphId: string,
  body: CallGraphToolRequest,
  signal?: AbortSignal,
) {
  return request<CallNodeToolResponse>(
    "POST",
    projectPath(
      workspaceId,
      projectId,
      `/graphs/${encodeURIComponent(graphId)}/call`,
    ),
    { body, signal },
  );
}

export interface ListRunsOptions {
  readonly activeOnly?: boolean;
  /** Only the Runs started on this Graph. */
  readonly graphId?: string;
  /** The last Run of the page already read: the older Runs after it. */
  readonly before?: string;
}

export function listRuns(
  workspaceId: string,
  projectId: string,
  options: ListRunsOptions = {},
  signal?: AbortSignal,
) {
  const params = new URLSearchParams();
  if (options.activeOnly !== undefined) {
    params.set("active", options.activeOnly ? "true" : "false");
  }
  if (options.graphId) params.set("graph_id", options.graphId);
  if (options.before) params.set("before", options.before);
  const encoded = params.toString();
  const query = encoded ? `?${encoded}` : "";
  return request<RunList>(
    "GET",
    projectPath(workspaceId, projectId, `/runs${query}`),
    { signal },
  );
}

export function getRun(
  workspaceId: string,
  projectId: string,
  runId: string,
  signal?: AbortSignal,
) {
  return request<RunDetail>(
    "GET",
    projectPath(workspaceId, projectId, `/runs/${encodeURIComponent(runId)}`),
    { signal },
  );
}

/** Withdraw one Run's demand. A computation another Run still needs goes on. */
export function cancelRun(
  workspaceId: string,
  projectId: string,
  runId: string,
) {
  return request<Run>(
    "POST",
    projectPath(
      workspaceId,
      projectId,
      `/runs/${encodeURIComponent(runId)}/cancel`,
    ),
  );
}

/** Derived state for every instance of the Project. Nothing here is stored. */
export function listProjectInstances(
  workspaceId: string,
  projectId: string,
  signal?: AbortSignal,
) {
  return request<InstanceStateList>(
    "GET",
    projectPath(workspaceId, projectId, "/instances"),
    { signal },
  );
}

/**
 * One instance's state and the last result it produced, which may be stale.
 *
 * A result is addressed by the instance, never by the Run that asked for it,
 * so the caller names the instance: the node, and the call path of the callee
 * for a node reached through a call node.
 */
export function getInstanceResult(
  workspaceId: string,
  projectId: string,
  instance: Pick<InstanceKey, "node_id"> & {
    call_path?: readonly string[];
  },
  signal?: AbortSignal,
) {
  return request<InstanceResult>(
    "GET",
    projectPath(workspaceId, projectId, "/instance-result") +
      `?${instanceQuery(instance.node_id, instance.call_path)}`,
    { signal },
  );
}

export function getInstanceResults(
  workspaceId: string,
  projectId: string,
  body: InstanceResultsRequest,
  signal?: AbortSignal,
) {
  return request<readonly InstanceResult[]>(
    "POST",
    projectPath(workspaceId, projectId, "/instance-results"),
    { body, signal },
  );
}

/**
 * The outputs one step instance had, newest first (at most 20), with the
 * settings and Run that produced each. `current` marks the one the step shows
 * now, which is not always the newest.
 */
export function getInstanceHistory(
  workspaceId: string,
  projectId: string,
  instance: {
    nodeId: string;
    callPath?: readonly string[];
    limit?: number;
  },
  signal?: AbortSignal,
) {
  const query = instanceQuery(instance.nodeId, instance.callPath);
  if (instance.limit !== undefined) query.set("limit", String(instance.limit));
  return request<InstanceHistory>(
    "GET",
    `${projectPath(workspaceId, projectId, "/instance-history")}?${query}`,
    { signal },
  );
}
