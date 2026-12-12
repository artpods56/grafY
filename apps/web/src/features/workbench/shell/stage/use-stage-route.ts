"use client";

import * as React from "react";
import { useSearchParams } from "next/navigation";

import {
  hrefWithParams,
  type HistoryParamWrite,
} from "@/lib/url/history-param";

import {
  parseStageUrl,
  parseStageViewId,
  planStageUrlWrite,
  serializeStageUrl,
  stageUrlOpen,
} from "./stage-route";
import type { StageView } from "./stage-types";
import type { SavedPresentationView } from "./stage-views-adapter";

export interface StageRoute {
  /** The view the current query parses to, or null when Stage is closed. */
  readonly urlView: StageView | null;
  /**
   * The saved view `?view=` names, resolved or not. With `urlView` null it is
   * a view that has not loaded yet or no longer exists.
   */
  readonly urlViewId: string | null;
  /** Opens (push), changes (replace), or closes (back, or replace on a loaded link). */
  readonly syncView: (next: StageView | null) => void;
  /** Clears Stage's params in place. A Graph switch uses this. */
  readonly dismiss: () => void;
  /** Whether the current history entry is one Stage pushed. */
  readonly ownsEntry: () => boolean;
}

type StageHistoryWriter = {
  write(next: StageView | null): void;
  ownsEntry(): boolean;
  dispose(): void;
};

/**
 * Stage is open when `view`, `review`, `pane`, or a legacy `focus` parses, and a
 * change from one of those to another has to stay on the same history entry.
 * `createHistoryParamWriter` watches a single param, so the choice itself is
 * `planStageUrlWrite` (the same push / replace / back rules) and the entry is
 * applied with `hrefWithParams`. The hold across Back matches that writer:
 * a close and a following open in one turn wait until Back lands.
 */
function createStageHistoryWriter(): StageHistoryWriter {
  let owned = false;
  let backPending = false;
  let held: { readonly next: StageView | null } | null = null;

  const onPopState = () => {
    owned = false;
    if (!backPending) return;
    backPending = false;
    const pending = held;
    held = null;
    if (pending) write(pending.next);
  };
  window.addEventListener("popstate", onPopState);

  function apply(plan: HistoryParamWrite, next: StageView | null): void {
    switch (plan.kind) {
      case "push":
        window.history.pushState(null, "", plan.url);
        owned = true;
        break;
      case "back":
        owned = false;
        backPending = true;
        window.history.back();
        break;
      case "replace":
        window.history.replaceState(null, "", plan.url);
        if (next === null) owned = false;
        break;
      case "none":
        break;
      default: {
        const exhaustive: never = plan;
        return exhaustive;
      }
    }
  }

  function write(next: StageView | null): void {
    if (backPending) {
      held = { next };
      return;
    }
    apply(
      planStageUrlWrite({
        href: window.location.href,
        next,
        ownsEntry: owned,
      }),
      next,
    );
  }

  return {
    write,
    ownsEntry: () => owned,
    dispose() {
      window.removeEventListener("popstate", onPopState);
    },
  };
}

export function useStageRoute(
  resolveLegacyFocusKind?: (id: string) => "card" | "node",
  resolveSavedView?: (viewId: string) => SavedPresentationView | null,
): StageRoute {
  // Null outside the App Router, whatever the type says.
  const searchParams: URLSearchParams | null = useSearchParams();
  const query = searchParams?.toString() ?? "";
  const urlView = React.useMemo(
    () =>
      parseStageUrl(
        query ? new URLSearchParams(query) : null,
        resolveLegacyFocusKind,
        resolveSavedView,
      ),
    [query, resolveLegacyFocusKind, resolveSavedView],
  );
  const urlViewId = React.useMemo(
    () => parseStageViewId(query ? new URLSearchParams(query) : null),
    [query],
  );

  const writerRef = React.useRef<StageHistoryWriter | null>(null);
  const writer = React.useCallback(() => {
    writerRef.current ??= createStageHistoryWriter();
    return writerRef.current;
  }, []);
  React.useEffect(
    () => () => {
      writerRef.current?.dispose();
      writerRef.current = null;
    },
    [],
  );

  const syncView = React.useCallback(
    (next: StageView | null) => {
      writer().write(next);
    },
    [writer],
  );

  const dismiss = React.useCallback(() => {
    const href = window.location.href;
    if (!stageUrlOpen(new URL(href).searchParams)) return;
    window.history.replaceState(
      null,
      "",
      hrefWithParams(href, serializeStageUrl(null)),
    );
    writerRef.current?.dispose();
    writerRef.current = null;
  }, []);

  const ownsEntry = React.useCallback(
    () => writerRef.current?.ownsEntry() ?? false,
    [],
  );

  return { urlView, urlViewId, syncView, dismiss, ownsEntry };
}
