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
  Run,
  RunList,
  StartRunRequest,
} from "./contract";
import { projectPath } from "./project-path";

// --- Runs ------------------------------------------------------------------
// A Run is a demand for freshness on named node instances of one Graph. It is
// started, listed, read and cancelled; it is never "executed" or "streamed".

function instanceQuery(params: {
  graph_id: string;
  node_id: string;
  call_path?: readonly string[];
}): string {
  const query = new URLSearchParams({
    graph_id: params.graph_id,
    node_id: params.node_id,
  });
  for (const segment of params.call_path ?? []) {
    query.append("call_path", segment);
  }
  return query.toString();
}

/** Ask for a Graph's targets to become fresh. Returns the Run that holds the demand. */
export function startRun(
  workspaceId: string,
  projectId: string,
  body: StartRunRequest,
) {
  return request<Run>("POST", projectPath(workspaceId, projectId, "/runs"), {
    body,
  });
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
  graphId: string,
  nodeId: string,
  body: CallNodeToolRequest,
  signal?: AbortSignal,
) {
  return request<CallNodeToolResponse>(
    "POST",
    projectPath(
      workspaceId,
      projectId,
      `/graphs/${encodeURIComponent(graphId)}/nodes/${encodeURIComponent(nodeId)}/call`,
    ),
    { body, signal },
  );
}

/** Invoke a sibling Graph through its public ports without placing a call node. */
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
  /** Only this Graph's Runs. */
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
  return request<Run>(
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

/** Derived state for every instance of one Graph. Nothing here is stored. */
export function listGraphInstances(
  workspaceId: string,
  projectId: string,
  graphId: string,
  signal?: AbortSignal,
) {
  return request<InstanceStateList>(
    "GET",
    projectPath(
      workspaceId,
      projectId,
      `/graphs/${encodeURIComponent(graphId)}/instances`,
    ),
    { signal },
  );
}

/**
 * One instance's state and the last result it produced, which may be stale.
 *
 * A result is addressed by the instance, never by the Run that asked for it,
 * so the caller names the instance: Graph, node, and the call path of the
 * callee for a node reached through a call node.
 */
export function getInstanceResult(
  workspaceId: string,
  projectId: string,
  instance: Pick<InstanceKey, "graph_id" | "node_id"> & {
    call_path?: readonly string[];
  },
  signal?: AbortSignal,
) {
  return request<InstanceResult>(
    "GET",
    projectPath(workspaceId, projectId, "/instance-result") +
      `?${instanceQuery({
        graph_id: instance.graph_id,
        node_id: instance.node_id,
        call_path: instance.call_path,
      })}`,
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
    graphId: string;
    nodeId: string;
    callPath?: readonly string[];
    limit?: number;
  },
  signal?: AbortSignal,
) {
  const query = new URLSearchParams({
    graph_id: instance.graphId,
    node_id: instance.nodeId,
  });
  for (const segment of instance.callPath ?? []) {
    query.append("call_path", segment);
  }
  if (instance.limit !== undefined) query.set("limit", String(instance.limit));
  return request<InstanceHistory>(
    "GET",
    `${projectPath(workspaceId, projectId, "/instance-history")}?${query}`,
    { signal },
  );
}
