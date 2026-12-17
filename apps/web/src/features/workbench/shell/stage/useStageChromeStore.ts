"use client";

import * as React from "react";
import { useSearchParams } from "next/navigation";

import {
  createStageChromeStore,
  type StageChromeSnapshot,
  type StageChromeStore,
} from "./stage-chrome-store";
import { parseStageUrl } from "./stage-route";

/**
 * Creates one `StageChromeStore` per Workbench mount, synchronously seeded from
 * the initial Stage URL parameters so deep-linked `?review=`/`?pane=`/`?focus=`
 * URLs render with `stageOpen === true` on the first paint without flashing the
 * canvas (while unresolved `?view=` links wait for `graphReady`, matching
 * `useStageSession`).
 */
export function useStageChromeStore(): StageChromeStore {
  const searchParams = useSearchParams();
  const [store] = React.useState(() =>
    createStageChromeStore(parseStageUrl(searchParams) !== null),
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
