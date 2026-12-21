import type { ScopedMutator } from "swr";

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
  mutate: ScopedMutator,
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

  let saved = false;
  try {
    await queue?.at(-1)?.operation;
    saved = true;
  } finally {
    const remaining = await mutate<ProjectWrite[]>(
      PROJECT_WRITES_KEY,
      (current = []) => {
        if (!saved) return current.filter((item) => item.change !== change);
        return current.map((item) =>
          item.change === change ? { ...item, operation: null } : item,
        );
      },
      { revalidate: false },
    );
    // Commit successes together so no list mutation interrupts a Duplicate
    // refresh while another write is outstanding.
    const batch =
      remaining?.filter((item) => item.workspaceId === workspaceId) ?? [];
    if (!batch.some((item) => item.operation)) {
      if (batch.length) {
        void mutate<ProjectBrowserList>(
          ALL_PROJECTS_KEY,
          (list) => applyProjectWrites(list, batch),
          { revalidate: false },
        );
        if (batch.some(({ change }) => "name" in change || "trash" in change)) {
          void mutate<ProjectList>(
            workspaceProjectsKey(workspaceId),
            (list) => applyProjectWrites(list, batch, workspaceId),
            { revalidate: false },
          );
        }
        void mutate<ProjectWrite[]>(
          PROJECT_WRITES_KEY,
          (current = []) => current.filter((item) => !batch.includes(item)),
          { revalidate: false },
        );
      }
      void onChanged();
    }
  }
}
