import type { ScopedMutator } from "swr";

import { ALL_PROJECTS_KEY, workspaceProjectsKey } from "@/hooks/use-api";
import type { ProjectBrowserItem, ProjectSummary } from "@/lib/api/contract";

export type ProjectSummaryChange =
  | { id: string; starred: boolean }
  | { id: string; archived: boolean }
  | { id: string; name: string }
  | { id: string; trash: true };

/**
 * Both lists share a cache key with unrelated Projects. SWR's whole-value
 * rollback would erase concurrent changes to their rows. Undo only the row
 * this write replaced, leaving any newer server response intact.
 */
export async function mutateProjectSummary(
  mutate: ScopedMutator,
  workspaceId: string,
  change: ProjectSummaryChange,
  write: () => Promise<void>,
): Promise<void> {
  const rollback: (() => Promise<unknown>)[] = [];

  function patch<Row extends ProjectSummary>(key: string) {
    type List = {
      readonly projects: readonly Row[];
      readonly optimisticBase?: symbol;
    };
    function update(current: List | undefined) {
      if (!current) return current;
      const index = current.projects.findIndex(
        (project) => project.id === change.id,
      );
      const before = current.projects[index];
      if (!before) return current;
      const next = "trash" in change ? null : { ...before, ...change };
      const projects = [...current.projects];
      if (next) projects[index] = next;
      else projects.splice(index, 1);

      // Local edits share a marker. A server list has none, so SWR replaces
      // the optimistic list even when the remaining rows are deeply equal.
      const optimisticBase = current.optimisticBase ?? Symbol();
      const undo = (latest: List | undefined) => {
        if (latest?.optimisticBase !== optimisticBase) return latest;
        const rows = [...latest.projects];
        if (next) {
          const at = rows.indexOf(next);
          if (at < 0) return latest;
          rows[at] = before;
        } else {
          if (rows.some((row) => row.id === before.id)) return latest;
          rows.splice(index, 0, before);
        }
        return { ...latest, projects: rows };
      };
      rollback.push(() => mutate<List>(key, undo, { revalidate: false }));
      return { projects, optimisticBase };
    }
    return mutate<List>(key, update, { revalidate: false });
  }

  const updates: Promise<unknown>[] = [
    patch<ProjectBrowserItem>(ALL_PROJECTS_KEY),
  ];
  if ("name" in change || "trash" in change) {
    updates.push(patch<ProjectSummary>(workspaceProjectsKey(workspaceId)));
  }
  await Promise.all(updates);
  try {
    await write();
  } catch (error) {
    await Promise.all(rollback.map((undo) => undo()));
    throw error;
  }
}
