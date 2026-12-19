import type { GraphDefinition } from "@/lib/api";
import type { SavedPresentationView } from "./stage/stage-views-adapter";

export type ProjectViewMode = "edit" | "use";

export interface ProjectViewTarget {
  readonly graphId: string;
  readonly viewId: string;
}

export interface ProjectViewEntry extends ProjectViewTarget {
  readonly graphName: string;
  readonly title: string;
}

export interface ProjectViewNavigation {
  readonly projectViews: readonly ProjectViewEntry[];
  readonly onOpenProjectView: (
    target: ProjectViewTarget,
    mode: ProjectViewMode,
  ) => void;
  readonly onCopyUseLink: (target: ProjectViewTarget) => void;
}

/** Project order is durable. The active definition can be ahead of the room head. */
export function projectViewEntries(
  graphs: readonly GraphDefinition[],
  openGraphId: string | null,
  savedViews: readonly SavedPresentationView[],
): readonly ProjectViewEntry[] {
  return graphs.flatMap((graph) => {
    const views =
      graph.id === openGraphId
        ? savedViews
        : (graph.document.presentation?.views ?? []);
    return views.map((view) => ({
      graphId: graph.id,
      graphName: graph.name,
      viewId: view.id,
      title: view.title,
    }));
  });
}

export type ProjectViewStatus =
  "none" | "pending" | "ready" | "missing" | "ambiguous";

export function resolveProjectView({
  projectViews,
  requestedGraphId,
  requestedViewId,
  useMode,
  loading,
  openGraphId,
}: {
  readonly projectViews: readonly ProjectViewEntry[] | null;
  readonly requestedGraphId: string | null;
  readonly requestedViewId: string | null;
  readonly useMode: boolean;
  readonly loading: boolean;
  readonly openGraphId: string | null;
}): {
  readonly viewStatus: ProjectViewStatus;
  readonly viewTarget: ProjectViewEntry | null;
} {
  if (!requestedViewId) {
    return { viewStatus: useMode ? "missing" : "none", viewTarget: null };
  }
  if (projectViews === null || loading) {
    return { viewStatus: "pending", viewTarget: null };
  }
  const matches = projectViews.filter(
    (entry) =>
      entry.viewId === requestedViewId &&
      (requestedGraphId === null || entry.graphId === requestedGraphId),
  );
  if (matches.length > 1) return { viewStatus: "ambiguous", viewTarget: null };
  const viewTarget = matches[0];
  if (!viewTarget) return { viewStatus: "missing", viewTarget: null };
  return {
    viewStatus: viewTarget.graphId === openGraphId ? "ready" : "pending",
    viewTarget,
  };
}
