import { request } from "./client";
import type {
  CheckpointProjectRequest,
  CheckpointProjectResponse,
  CollaborativeHead,
  CreateProjectRequest,
  GraphDefinition,
  CopyExactHeadRequest,
  ImportProjectRequest,
  ImportProjectResponse,
  InstanceKey,
  InstanceResult,
  InstanceResultsRequest,
  InstanceStateList,
  Project,
  ProjectCheckpoint,
  ProjectCheckpointList,
  ProjectExport,
  ProjectFolder,
  ProjectFolderList,
  ProjectOrganization,
  ProjectNodeSecrets,
  CallGraphToolRequest,
  CallNodeToolRequest,
  CallNodeToolResponse,
  Run,
  RunList,
  StartRunRequest,
  SubmitProjectCommandRequest,
  SubmitProjectCommandResponse,
  ReviewDecisionsResponse,
  SubmitReviewDecisionsRequest,
  SubmitReviewDecisionsResponse,
  SavedGraph,
  UserProjectState,
} from "./contract";

function workspacePath(workspaceId: string, suffix = ""): string {
  return `/v1/workspaces/${encodeURIComponent(workspaceId)}${suffix}`;
}

function projectPath(
  workspaceId: string,
  projectId: string,
  suffix = "",
): string {
  return workspacePath(
    workspaceId,
    `/projects/${encodeURIComponent(projectId)}${suffix}`,
  );
}

/**
 * Create a Project with its first Graph. The caller names both: the Project is
 * what a person opens, the Graph is the canvas inside it.
 */
export function createProject(workspaceId: string, body: CreateProjectRequest) {
  return request<Project>("POST", workspacePath(workspaceId, "/projects"), {
    body,
  });
}

/**
 * Tell the server this person opened a saved Project, so Projects can sort by
 * when each one was last opened. The frame calls it once per opened Project.
 */
export function markProjectOpened(
  workspaceId: string,
  projectId: string,
): Promise<UserProjectState> {
  return request<UserProjectState>(
    "POST",
    projectPath(workspaceId, projectId, "/opened"),
  );
}

export function deleteProject(
  workspaceId: string,
  projectId: string,
  options?: {
    expectedRoomEpoch?: string;
    expectedSequence?: number;
  },
) {
  const query = new URLSearchParams();
  if (
    options?.expectedRoomEpoch !== undefined &&
    options.expectedSequence !== undefined
  ) {
    query.set("expected_room_epoch", options.expectedRoomEpoch);
    query.set("expected_sequence", String(options.expectedSequence));
  }
  const suffix = query.size > 0 ? `?${query}` : "";
  return request<undefined>(
    "DELETE",
    projectPath(workspaceId, projectId, suffix),
  );
}

/** The head the author's document is projected from, with the whole Project document. */
export function getCollaborativeHead(
  workspaceId: string,
  projectId: string,
  signal?: AbortSignal,
): Promise<CollaborativeHead> {
  return request<CollaborativeHead>(
    "GET",
    projectPath(workspaceId, projectId, "/head"),
    { signal },
  );
}

/**
 * One Graph of a Project's document, as the canvas sees it.
 *
 * A Project document holds every Graph, so opening a Workbench is a projection,
 * not a request: the revision the canvas saves against is the Project head's
 * collaboration sequence, shared by all of its Graphs.
 */
export function graphFromProjectHead(
  head: CollaborativeHead,
  graphId: string,
): SavedGraph | null {
  const graph = head.document.graphs.find(
    (candidate: GraphDefinition) => candidate.id === graphId,
  );
  if (!graph) return null;
  return {
    id: graph.id,
    name: graph.name,
    revision: head.collaboration_sequence,
    created_at: head.updated_at,
    updated_at: head.updated_at,
    document: graph.document,
  };
}

export function submitProjectCommand(
  workspaceId: string,
  projectId: string,
  requestBody: SubmitProjectCommandRequest,
): Promise<SubmitProjectCommandResponse> {
  return request<SubmitProjectCommandResponse>(
    "POST",
    projectPath(workspaceId, projectId, "/commands"),
    { body: requestBody },
  );
}

export function checkpointProject(
  workspaceId: string,
  projectId: string,
  requestBody: CheckpointProjectRequest,
): Promise<CheckpointProjectResponse> {
  return request<CheckpointProjectResponse>(
    "POST",
    projectPath(workspaceId, projectId, "/checkpoints"),
    { body: requestBody },
  );
}

/** Export a whole Project (or one retained checkpoint revision) as portable JSON. */
export function exportProject(
  workspaceId: string,
  projectId: string,
  options?: { revision?: number; signal?: AbortSignal },
): Promise<ProjectExport> {
  const query = new URLSearchParams();
  if (options?.revision !== undefined) {
    query.set("revision", String(options.revision));
  }
  const suffix = query.size > 0 ? `/export?${query}` : "/export";
  return request<ProjectExport>(
    "GET",
    projectPath(workspaceId, projectId, suffix),
    { signal: options?.signal },
  );
}

/** Import a portable Project JSON envelope as a new Project in the workspace. */
export function importProject(
  workspaceId: string,
  body: ImportProjectRequest,
): Promise<ImportProjectResponse> {
  return request<ImportProjectResponse>(
    "POST",
    workspacePath(workspaceId, "/projects/import"),
    { body },
  );
}

/**
 * Copy a Project's exact head into `targetWorkspaceId` (Duplicate when it is the
 * source Workspace, Copy to another workspace otherwise).
 */
export function copyProject(
  targetWorkspaceId: string,
  body: CopyExactHeadRequest,
): Promise<Project> {
  return request<Project>(
    "POST",
    workspacePath(targetWorkspaceId, "/projects/copies"),
    { body },
  );
}

export function starProject(
  workspaceId: string,
  projectId: string,
  starred: boolean,
): Promise<UserProjectState> {
  return request<UserProjectState>(
    starred ? "PUT" : "DELETE",
    projectPath(workspaceId, projectId, "/star"),
  );
}

export function archiveProject(
  workspaceId: string,
  projectId: string,
  archived: boolean,
): Promise<ProjectOrganization> {
  return request<ProjectOrganization>(
    archived ? "PUT" : "DELETE",
    projectPath(workspaceId, projectId, "/archive"),
  );
}

export function assignProjectFolder(
  workspaceId: string,
  projectId: string,
  folderId: string | null,
): Promise<ProjectOrganization> {
  return request<ProjectOrganization>(
    "PUT",
    projectPath(workspaceId, projectId, "/folder"),
    { body: { folder_id: folderId } },
  );
}

export function projectFoldersPath(workspaceId: string): string {
  return workspacePath(workspaceId, "/project-folders");
}

export function listProjectFolders(
  workspaceId: string,
): Promise<ProjectFolderList> {
  return request<ProjectFolderList>("GET", projectFoldersPath(workspaceId));
}

export function createProjectFolder(
  workspaceId: string,
  name: string,
): Promise<ProjectFolder> {
  return request<ProjectFolder>("POST", projectFoldersPath(workspaceId), {
    body: { name },
  });
}

/** The retained versions of a Project, as the server lists them. */
export function listProjectCheckpoints(
  workspaceId: string,
  projectId: string,
  signal?: AbortSignal,
): Promise<ProjectCheckpointList> {
  return request<ProjectCheckpointList>(
    "GET",
    projectPath(workspaceId, projectId, "/checkpoints"),
    { signal },
  );
}

export function getProjectCheckpoint(
  workspaceId: string,
  projectId: string,
  revision: number,
  signal?: AbortSignal,
): Promise<ProjectCheckpoint> {
  return request<ProjectCheckpoint>(
    "GET",
    projectPath(workspaceId, projectId, `/checkpoints/${revision}`),
    { signal },
  );
}

/** Write a retained version forward as the current state; peers rehydrate. */
export function restoreProjectCheckpoint(
  workspaceId: string,
  projectId: string,
  revision: number,
  requestBody: CheckpointProjectRequest,
): Promise<CheckpointProjectResponse> {
  return request<CheckpointProjectResponse>(
    "POST",
    projectPath(workspaceId, projectId, `/checkpoints/${revision}/restore`),
    { body: requestBody },
  );
}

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

export function listReviewDecisions(
  workspaceId: string,
  projectId: string,
  graphId: string,
  nodeId: string,
) {
  return request<ReviewDecisionsResponse>(
    "GET",
    projectPath(
      workspaceId,
      projectId,
      `/graphs/${encodeURIComponent(graphId)}/reviews/${encodeURIComponent(nodeId)}/decisions`,
    ),
  );
}

/** A reviewer submits changes to one review queue without authoring the Project. */
export function submitReviewDecisions(
  workspaceId: string,
  projectId: string,
  graphId: string,
  nodeId: string,
  body: SubmitReviewDecisionsRequest,
) {
  return request<SubmitReviewDecisionsResponse>(
    "POST",
    projectPath(
      workspaceId,
      projectId,
      `/graphs/${encodeURIComponent(graphId)}/reviews/${encodeURIComponent(nodeId)}/decisions`,
    ),
    { body },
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

// --- Node secrets ----------------------------------------------------------

export function getProjectNodeSecrets(
  workspaceId: string,
  projectId: string,
  graphId: string,
  signal?: AbortSignal,
) {
  const query = new URLSearchParams({ graph_id: graphId });
  return request<ProjectNodeSecrets>(
    "GET",
    `${projectPath(workspaceId, projectId, "/node-secrets")}?${query}`,
    { signal },
  );
}
