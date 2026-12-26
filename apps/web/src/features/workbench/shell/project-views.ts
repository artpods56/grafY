export type ProjectViewMode = "edit" | "use";

export interface ProjectViewTarget {
  readonly viewId: string;
}

export interface ProjectViewEntry extends ProjectViewTarget {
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

/** Case- and Polish-diacritic-insensitive fold (avoids `\p{Diacritic}` for StyleX). */
function foldViewSearch(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replaceAll("ł", "l");
}

/** Filters Project Views by title, folding accents. */
export function filterProjectViews(
  views: readonly ProjectViewEntry[],
  query: string,
): readonly ProjectViewEntry[] {
  const term = foldViewSearch(query.trim());
  if (!term) return views;
  return views.filter((view) => foldViewSearch(view.title).includes(term));
}

/**
 * Bounded inline View slots for the segmented pill: keeps up to `limit` views
 * inline, swapping the active saved view into the last inline slot if it lives
 * in overflow so the active view is always visible on the bar.
 */
export function projectViewPillSlots(
  views: readonly ProjectViewEntry[],
  active: ProjectViewEntry | null,
  limit = 3,
): {
  readonly inline: readonly ProjectViewEntry[];
  readonly overflow: number;
} {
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

export function projectViewEntries(
  savedViews: readonly { readonly id: string; readonly title: string }[],
): readonly ProjectViewEntry[] {
  return savedViews.map((view) => ({ viewId: view.id, title: view.title }));
}

export type ProjectViewStatus =
  "none" | "pending" | "ready" | "missing" | "ambiguous";

export function resolveProjectView({
  projectViews,
  requestedViewId,
  useMode,
  loading,
}: {
  readonly projectViews: readonly ProjectViewEntry[] | null;
  readonly requestedViewId: string | null;
  readonly useMode: boolean;
  readonly loading: boolean;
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
    (entry) => entry.viewId === requestedViewId,
  );
  if (matches.length > 1) return { viewStatus: "ambiguous", viewTarget: null };
  const viewTarget = matches[0];
  if (!viewTarget) return { viewStatus: "missing", viewTarget: null };
  return {
    viewStatus: "ready",
    viewTarget,
  };
}
