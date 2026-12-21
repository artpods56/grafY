"use client";

import * as React from "react";
import useSWR, { useSWRConfig, type ScopedMutator } from "swr";
import {
  getOperatorStatus,
  listMyWorkspaceInvitations,
  listWorkspaceInvitations,
  listWorkspaceMembers,
  listWorkspacePacks,
  listWorkspaces,
  workspacePacksPath,
  type AdminOperatorStatus,
  type CatalogPack,
  type NodeRegistry,
  type ProjectBrowserList,
  type ProjectFolderList,
  type ProjectList,
  type Workspace,
  type WorkspaceInvitation,
  type WorkspaceInvitationForRecipient,
  type WorkspaceMember,
} from "@/lib/api";
import { ApiError } from "@/lib/api/client";
import { projectFoldersPath } from "@/lib/api/projects";

/**
 * Keyed SWR hooks over the Grafy API (global fetcher is `apiFetcher`).
 *
 * Project summaries come from two endpoints that share one authoritative
 * contract: node and edge counts plus `updated_at` always describe the
 * collaborative draft head, `revision` is the durable checkpoint revision,
 * and `draft_pending` marks a head that is ahead of that checkpoint.
 */

/** Every Project the person can reach, across their Workspaces. */
export const ALL_PROJECTS_KEY = "/v1/me/projects";

/** The Projects of one Workspace. */
export function workspaceProjectsKey(workspaceId: string): string {
  return `/v1/workspaces/${encodeURIComponent(workspaceId)}/projects`;
}

/** Revalidate every discovery surface a Project mutation touches. */
export async function revalidateProjectSummaries(
  mutate: ScopedMutator,
  workspaceId?: string,
): Promise<void> {
  const keys = [
    workspaceId ? workspaceProjectsKey(workspaceId) : null,
    ALL_PROJECTS_KEY,
  ];
  await Promise.all(
    keys.filter((key) => key !== null).map((key) => mutate(key)),
  );
}

/** Revalidate both Project-list caches from any component. */
export function useProjectSummaryRefresh(): (
  workspaceId?: string,
) => Promise<void> {
  const { mutate } = useSWRConfig();
  return React.useCallback(
    (workspaceId?: string) => revalidateProjectSummaries(mutate, workspaceId),
    [mutate],
  );
}

export function workspaceNodeRegistryKey(workspaceId: string): string {
  return `/v1/workspaces/${encodeURIComponent(workspaceId)}/nodes`;
}

export function useNodeRegistry(workspaceId?: string) {
  return useSWR<NodeRegistry>(
    workspaceId ? workspaceNodeRegistryKey(workspaceId) : null,
  );
}

export type ProjectSummaryChange =
  | { id: string; starred: boolean }
  | { id: string; archived: boolean }
  | { id: string; name: string }
  | { id: string; trash: true };

export interface ProjectWrite {
  workspaceId: string;
  change: ProjectSummaryChange;
  /** Null once saved, until the batch is folded into both lists. */
  operation: Promise<void> | null;
}

// Keep the queue across navigation, separate from both lists. A refresh can
// then bring in new Projects without discarding changes still being saved.
export const PROJECT_WRITES_KEY = "project-summary-writes";

export function applyProjectWrites<List extends ProjectList>(
  list: List | undefined,
  writes: readonly ProjectWrite[] = [],
  workspaceId?: string,
): List | undefined {
  if (!list || !writes.length) return list;
  const projects = [...list.projects];
  for (const write of writes) {
    const { change } = write;
    if (workspaceId) {
      if (write.workspaceId !== workspaceId) continue;
      if ("starred" in change || "archived" in change) continue;
    }
    const index = projects.findIndex((row) => row.id === change.id);
    const row = projects[index];
    if (!row) continue;
    if ("trash" in change) projects.splice(index, 1);
    else projects[index] = { ...row, ...change };
  }
  return { ...list, projects };
}

function useProjectList<List extends ProjectList>(
  key: string | null,
  workspaceId?: string,
) {
  const list = useSWR<List>(key);
  const { data: writes } = useSWR<ProjectWrite[]>(PROJECT_WRITES_KEY, {
    fetcher: undefined,
  });
  const data = React.useMemo(
    () => applyProjectWrites(list.data, writes, workspaceId),
    [list.data, writes, workspaceId],
  );
  return { ...list, data };
}

export function useWorkspaceProjects(workspaceId?: string) {
  return useProjectList<ProjectList>(
    workspaceId ? workspaceProjectsKey(workspaceId) : null,
    workspaceId,
  );
}

/**
 * Every Project this person can reach, with star, archive, folder and last
 * opened: the Projects page filters it to one Workspace.
 */
export function useMyProjects(enabled = true) {
  return useProjectList<ProjectBrowserList>(enabled ? ALL_PROJECTS_KEY : null);
}

/** The Project folders of one Workspace. */
export function useProjectFolders(workspaceId?: string) {
  return useSWR<ProjectFolderList>(
    workspaceId ? projectFoldersPath(workspaceId) : null,
  );
}

/** Packs this Workspace can turn on, including whether Document OCR is on. */
export function useWorkspacePacks(workspaceId?: string) {
  return useSWR<readonly CatalogPack[]>(
    workspaceId ? workspacePacksPath(workspaceId) : null,
    () => {
      if (!workspaceId) {
        throw new Error("Workspace packs need a workspace.");
      }
      return listWorkspacePacks(workspaceId);
    },
  );
}

export function useWorkspaces(userId: string | undefined) {
  const { mutate } = useSWRConfig();
  return useSWR<readonly Workspace[]>(
    userId ? ["workspaces", userId] : null,
    () => listWorkspaces(),
    {
      onError(error, key) {
        // An offline retry replaces SWR's error. Evict denied memberships
        // from this user's cache so even a remounted route stays closed.
        if (
          error instanceof ApiError &&
          [401, 403, 404].includes(error.status)
        ) {
          void mutate(key, undefined, { revalidate: false });
        }
      },
    },
  );
}

export function useWorkspaceMembers(
  userId: string | undefined,
  workspaceId: string | undefined,
) {
  return useSWR<readonly WorkspaceMember[]>(
    userId && workspaceId ? ["workspace-members", userId, workspaceId] : null,
    () => listWorkspaceMembers(workspaceId!),
  );
}

export function useWorkspaceInvitations(
  userId: string | undefined,
  workspaceId: string | undefined,
) {
  return useSWR<readonly WorkspaceInvitation[]>(
    userId && workspaceId
      ? ["workspace-invitations", userId, workspaceId]
      : null,
    () => listWorkspaceInvitations(workspaceId!),
  );
}

export function useMyWorkspaceInvitations(userId: string | undefined) {
  return useSWR<readonly WorkspaceInvitationForRecipient[]>(
    userId ? ["my-workspace-invitations", userId] : null,
    () => listMyWorkspaceInvitations(),
  );
}

/** Whether the signed-in user may open the operator surfaces. */
export function useOperatorStatus(userId: string | undefined) {
  return useSWR<AdminOperatorStatus>(
    userId ? ["operator-status", userId] : null,
    () => getOperatorStatus(),
  );
}
