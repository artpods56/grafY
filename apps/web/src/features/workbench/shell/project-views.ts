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

export type ProjectViewListItem = Omit<ProjectViewEntry, "graphId"> & {
  readonly graphId: string | null;
};

/**
 * Display label for a Project View: plain title when unique across the Project,
 * disambiguated with `title · graphName` only when two definitions share a title.
 */
export function projectViewLabel(
  view: ProjectViewListItem,
  views: readonly ProjectViewListItem[],
): string {
  if (!view.graphName) return view.title;
  const collides = views.some(
    (other) => other.graphId !== view.graphId && other.title === view.title,
  );
  return collides ? `${view.title} · ${view.graphName}` : view.title;
}

/** Case- and Polish-diacritic-insensitive fold (avoids `\p{Diacritic}` for StyleX). */
function foldViewSearch(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replaceAll("ł", "l");
}

/** Filters Project Views by title or owning graph name, folding accents. */
export function filterProjectViews<T extends ProjectViewListItem>(
  views: readonly T[],
  query: string,
): readonly T[] {
  const term = foldViewSearch(query.trim());
  if (!term) return views;
  return views.filter(
    (view) =>
      foldViewSearch(view.title).includes(term) ||
      foldViewSearch(view.graphName).includes(term),
  );
}

/**
 * Bounded inline View slots for the segmented pill: keeps up to `limit` views
 * inline, swapping the active saved view into the last inline slot if it lives
 * in overflow so the active view is always visible on the bar.
 */
export function projectViewPillSlots<T extends ProjectViewListItem>(
  views: readonly T[],
  active: T | null,
  limit = 3,
): { readonly inline: readonly T[]; readonly overflow: number } {
  const capped = Math.max(1, limit);
  const inline = views.slice(0, capped);
  if (active && !inline.includes(active)) {
    inline[capped - 1] = active;
  }
  return {
    inline,
    overflow: Math.max(0, views.length - inline.length),
  };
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
