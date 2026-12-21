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
  Project,
  ProjectList,
  ProjectCheckpoint,
  ProjectCheckpointList,
  ProjectExport,
  ProjectFolder,
  ProjectFolderList,
  ProjectOrganization,
  ProjectNodeSecrets,
  SubmitProjectCommandRequest,
  SubmitProjectCommandResponse,
  SavedGraph,
  UserProjectState,
} from "./contract";
import { projectPath, workspacePath } from "./project-path";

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

export function listProjectTrash(workspaceId: string) {
  return request<ProjectList>(
    "GET",
    workspacePath(workspaceId, "/projects/trash"),
  );
}

export function restoreProjectFromTrash(
  workspaceId: string,
  projectId: string,
) {
  return request<undefined>(
    "POST",
    projectPath(workspaceId, projectId, "/restore"),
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
