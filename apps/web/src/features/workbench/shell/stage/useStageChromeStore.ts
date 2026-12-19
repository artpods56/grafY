"use client";

import * as React from "react";
import { useSearchParams } from "next/navigation";

import {
  createStageChromeStore,
  type StageChromeSnapshot,
  type StageChromeStore,
} from "./stage-chrome-store";
import { parseStageUrl, parseStageViewId } from "./stage-route";

/**
 * Reads the initial Stage URL once on mount and locks the boolean in state so
 * a narrow wrapper boundary above `React.memo(WorkbenchBody)` can seed the
 * initial paint without subscribing `WorkbenchBody` to subsequent Next.js
 * `?item=` / `?pane=` / `?review=` search-parameter churn.
 */
export function useStageSeed() {
  const searchParams = useSearchParams();
  const [initialStageOpen] = React.useState(
    () => parseStageUrl(searchParams) !== null,
  );
  const requestedViewId = parseStageViewId(searchParams);
  return {
    initialStageOpen,
    requestedViewId,
    requestedGraphId: requestedViewId
      ? searchParams?.get("graph") || null
      : null,
    useMode: searchParams?.get("mode") === "use",
  };
}

/**
 * Creates one `StageChromeStore` per Workbench mount, synchronously seeded from
 * `initialStageOpen` so deep-linked `?review=`/`?pane=`/`?focus=` URLs render
 * with `stageOpen === true` on the first paint without flashing the canvas
 * (while unresolved `?view=` links wait for `graphReady`, matching
 * `useStageSession`).
 *
 * Intentionally does NOT call `useSearchParams()` so the owner (`WorkbenchBody`)
 * never subscribes to Next.js URL query updates during Stage navigation.
 */
export function useStageChromeStore(
  initialStageOpen = false,
): StageChromeStore {
  const [store] = React.useState(() =>
    createStageChromeStore(initialStageOpen),
  );
  return store;
}

/**
 * Subscribes a shell consumer to one narrow slice of `StageChromeStore`.
 * Components that only read `store.actions` never subscribe at all.
 */
export function useStageChromeSelector<T>(
  store: StageChromeStore,
  selector: (snapshot: StageChromeSnapshot) => T,
): T {
  return React.useSyncExternalStore(
    store.subscribe,
    () => selector(store.getSnapshot()),
    () => selector(store.getSnapshot()),
  );
}
