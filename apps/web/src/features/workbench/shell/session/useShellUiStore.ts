"use client";

import * as React from "react";

import type { ShellUiState } from "./shell-ui-reducer";
import {
  createShellUiStore,
  type ShellUiDeps,
  type ShellUiStore,
} from "./shell-ui-store";

/**
 * React host for {@link createShellUiStore}. The owner component creates the
 * store once and never subscribes to state through this hook, so shell state
 * changes re-render only the components that select a slice — never the
 * owner. `deps.onCloseGridPanel` is re-synced after each render, so effects
 * always call the latest handler without rebuilding the store or its actions.
 */
export function useShellUiStore<TDiscovery = unknown, TContextMenu = unknown>(
  deps: ShellUiDeps,
): ShellUiStore<TDiscovery, TContextMenu> {
  const [store] = React.useState(() =>
    createShellUiStore<TDiscovery, TContextMenu>(deps),
  );
  const { onCloseGridPanel } = deps;
  React.useLayoutEffect(() => {
    store.setOnCloseGridPanel(onCloseGridPanel);
  }, [store, onCloseGridPanel]);
  return store;
}

/** Subscribe to one stable slice of the store's state. */
export function useShellUiSelector<TDiscovery, TContextMenu, TSelected>(
  store: ShellUiStore<TDiscovery, TContextMenu>,
  selector: (state: ShellUiState<TDiscovery, TContextMenu>) => TSelected,
): TSelected {
  const getSnapshot = React.useCallback(
    () => selector(store.getState()),
    [store, selector],
  );
  return React.useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
}

/** Shorthand for {@link useShellUiSelector} at a call site that already has both. */
export function useShellUiValue<TDiscovery, TContextMenu, TSelected>(
  store: ShellUiStore<TDiscovery, TContextMenu>,
  selector: (state: ShellUiState<TDiscovery, TContextMenu>) => TSelected,
): TSelected {
  return useShellUiSelector(store, selector);
}
