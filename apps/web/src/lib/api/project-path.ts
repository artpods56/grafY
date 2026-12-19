export function workspacePath(workspaceId: string, suffix = ""): string {
  return `/v1/workspaces/${encodeURIComponent(workspaceId)}${suffix}`;
}

export function projectPath(
  workspaceId: string,
  projectId: string,
  suffix = "",
): string {
  return workspacePath(
    workspaceId,
    `/projects/${encodeURIComponent(projectId)}${suffix}`,
  );
}
