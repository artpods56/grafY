"use client";

import * as React from "react";
import {
  itemsProgressOfFrame,
  liveProgressFor,
  type CellLiveProgressHistory,
  type ItemsFrame,
  type ItemsProgress,
} from "./live-progress";

type Listener = () => void;
export type ItemsOf = (nodeId: string) => ItemsProgress | null;

export interface NodeProgressSource {
  readonly store: {
    subscribeNode(key: string, listener: Listener): () => void;
    getNodeSnapshot(key: string): CellLiveProgressHistory | undefined;
    subscribeItems(listener: Listener): () => void;
    getItemsSnapshot(): ReadonlyMap<string, ItemsFrame>;
  };
  instanceFor(nodeId: string): { key: string; fingerprint: string } | null;
}

export const NodeProgressContext =
  React.createContext<NodeProgressSource | null>(null);

const noSubscription = () => () => {};
const empty = () => undefined;

export function useNodeProgress(nodeId?: string) {
  const source = React.useContext(NodeProgressContext);
  const store = source?.store;
  const instance = React.useMemo(
    () => (nodeId && source ? source.instanceFor(nodeId) : null),
    [nodeId, source],
  );
  const key = instance?.key;
  const subscribe = React.useCallback(
    (listener: Listener) =>
      store && key ? store.subscribeNode(key, listener) : noSubscription(),
    [key, store],
  );
  const history = React.useSyncExternalStore(
    subscribe,
    () => (key ? store?.getNodeSnapshot(key) : undefined),
    empty,
  );
  return instance ? liveProgressFor(history, instance.fingerprint) : null;
}

export function useItemsOf(enabled = true): ItemsOf | undefined {
  const source = React.useContext(NodeProgressContext);
  const store = enabled ? source?.store : undefined;
  const items = React.useSyncExternalStore(
    store?.subscribeItems ?? noSubscription,
    store?.getItemsSnapshot ?? empty,
    empty,
  );
  return React.useMemo(() => {
    if (!source || !items?.size) return undefined;
    return (nodeId: string) => {
      const instance = source.instanceFor(nodeId);
      return instance
        ? itemsProgressOfFrame(items.get(instance.key), instance.fingerprint)
        : null;
    };
  }, [items, source]);
}
