import { request } from "./client";
import type { ViewSnapshot } from "./contract";
import { projectPath } from "./project-path";

export function getViewSession(
  workspaceId: string,
  projectId: string,
  sessionId: string,
  signal?: AbortSignal,
) {
  return request<ViewSnapshot>(
    "GET",
    projectPath(
      workspaceId,
      projectId,
      `/view-sessions/${encodeURIComponent(sessionId)}`,
    ),
    { signal },
  );
}
