import { request } from "./client";
import type { NodeFieldOptions } from "./contract";
import { projectPath } from "./project-path";

export interface NodeFieldAddress {
  workspaceId: string;
  projectId: string;
  graphId: string;
  nodeId: string;
  fieldName: string;
  includeAll?: boolean;
}

/**
 * The choices one saved node's field could hold, read from the live head.
 *
 * Any value stays acceptable: this is a list of suggestions, not a constraint,
 * and a status other than `ok` says why there are none right now.
 */
export function listNodeFieldOptions(
  address: NodeFieldAddress,
  signal?: AbortSignal,
) {
  const { workspaceId, projectId, graphId, nodeId, fieldName, includeAll } =
    address;
  const query = includeAll ? "?include_all=true" : "";
  return request<NodeFieldOptions>(
    "GET",
    projectPath(
      workspaceId,
      projectId,
      `/graphs/${encodeURIComponent(graphId)}/nodes/${encodeURIComponent(nodeId)}/fields/${encodeURIComponent(fieldName)}/options${query}`,
    ),
    { signal },
  );
}
