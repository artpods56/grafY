"use client";

import * as React from "react";
import type { ArtifactValueFilter } from "@/lib/api/contract";

type Filters = readonly ArtifactValueFilter[];
export type SetPaneFilters = (id: string, filters: Filters) => void;

interface FilterState {
  readonly filters: Filters;
  readonly paused: ReadonlySet<number>;
}

interface TableFilters extends FilterState {
  readonly active: Filters;
  readonly change: (filters: Filters) => void;
  readonly toggle?: (index: number) => void;
  readonly reset?: () => void;
}

const EMPTY: Filters = [];
const NONE = new Set<number>();
export const TableFiltersContext = React.createContext<TableFilters | null>(
  null,
);

/** Reader changes live only for this opening of the pane. */
export function usePaneFilters(
  pane: { readonly id: string; readonly filters?: Filters } | undefined,
  useMode: boolean,
  save?: SetPaneFilters,
): TableFilters {
  const saved = pane?.filters ?? EMPTY;
  const [local, setLocal] = React.useState<
    (FilterState & { readonly pane: typeof pane }) | null
  >(null);
  if (local && (!useMode || local.pane !== pane)) setLocal(null);
  const filters = local?.filters ?? saved;
  const paused = local?.paused ?? NONE;
  const active = React.useMemo(
    () => (paused.size ? filters.filter((_, i) => !paused.has(i)) : filters),
    [filters, paused],
  );
  return {
    filters,
    active,
    paused,
    change(next) {
      if (!useMode) {
        if (pane) save?.(pane.id, next);
        return;
      }
      const kept = new Set<number>();
      next.forEach((filter, index) => {
        if (paused.has(filters.indexOf(filter))) kept.add(index);
      });
      setLocal({ pane, filters: next, paused: kept });
    },
    toggle: useMode
      ? (index) => {
          const next = new Set(paused);
          if (next.has(index)) next.delete(index);
          else next.add(index);
          setLocal({ pane, filters, paused: next });
        }
      : undefined,
    reset: local ? () => setLocal(null) : undefined,
  };
}
