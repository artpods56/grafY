import type { Cache, ScopedMutator } from "swr";

import {
  ALL_PROJECTS_KEY,
  applyProjectWrites,
  PROJECT_WRITES_KEY,
  type ProjectSummaryChange,
  type ProjectWrite,
  workspaceProjectsKey,
} from "@/hooks/use-api";
import type { ProjectBrowserList, ProjectList } from "@/lib/api/contract";

/**
 * Show each intent at once, but serialize requests to the same Project.
 * Removing a refused intent reveals the latest server row and any other edits.
 */
export async function mutateProjectSummary(
  { cache, mutate }: { cache: Cache; mutate: ScopedMutator },
  workspaceId: string,
  change: ProjectSummaryChange,
  write: () => Promise<void>,
  onChanged: () => unknown,
): Promise<void> {
  const queue = await mutate<ProjectWrite[]>(
    PROJECT_WRITES_KEY,
    (current = []) => {
      const previous = current.findLast((item) => item.change.id === change.id);
      const operation = (previous?.operation ?? Promise.resolve())
        .catch(() => undefined)
        .then(write);
      return [...current, { workspaceId, change, operation }];
    },
    { revalidate: false },
  );

  const pending = queue?.at(-1);
  if (!pending) return;
  try {
    await pending.operation;
    // A saved change must leave the queue before a later Restore refreshes the list.
    // Restart any read SWR discards here, such as a Duplicate refresh.
    void mutate<ProjectBrowserList>(
      ALL_PROJECTS_KEY,
      (list) => applyProjectWrites(list, [pending]),
      { revalidate: cache.get(ALL_PROJECTS_KEY)?.isValidating === true },
    );
    if ("name" in change || "trash" in change) {
      const key = workspaceProjectsKey(workspaceId);
      void mutate<ProjectList>(
        key,
        (list) => applyProjectWrites(list, [pending], workspaceId),
        { revalidate: cache.get(key)?.isValidating === true },
      );
    }
  } finally {
    const remaining = await mutate<ProjectWrite[]>(
      PROJECT_WRITES_KEY,
      (current = []) => current.filter((item) => item !== pending),
      { revalidate: false },
    );
    if (!remaining?.some((item) => item.workspaceId === workspaceId)) {
      void onChanged();
    }
  }
}
