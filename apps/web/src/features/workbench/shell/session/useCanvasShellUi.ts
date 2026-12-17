"use client";

import * as React from "react";

import {
  selectCollapsedAppendices,
  selectConfigSections,
  selectContextualDiscovery,
  selectInspectedPipe,
  selectLibraryInsertAt,
  selectPendingFolderDrop,
  type ShellUiStore,
} from "./shell-ui-store";
import type { ShellUi } from "./useShellUi";
import { useShellUiSelector } from "./useShellUiStore";

/**
 * Narrow canvas-controller adapter over {@link ShellUiStore}.
 *
 * Subscribes only to the 6 slices `useCanvasScene` and `useCanvasController`
 * read (`collapsedAppendices`, `configSections`, `libraryInsertAt`,
 * `contextualDiscovery`, `inspectedPipe`, `pendingFolderDrop`), leaving
 * `canvasMenu`, `libraryOpen` (when `insertAt === null`), `canvasUpload`,
 * `pendingConnectionRoute`, `shapesMenuOpen`, and `runsTarget` isolated to
 * their own scoped chrome subscribers.
 */
export function useCanvasShellUi<TDiscovery = unknown, TContextMenu = unknown>(
  store: ShellUiStore<TDiscovery, TContextMenu>,
): ShellUi<TDiscovery, TContextMenu> {
  const collapsedAppendices = useShellUiSelector(
    store,
    selectCollapsedAppendices,
  );
  const configSections = useShellUiSelector(store, selectConfigSections);
  const libraryInsertAt = useShellUiSelector(store, selectLibraryInsertAt);
  const contextualDiscovery = useShellUiSelector(
    store,
    selectContextualDiscovery,
  );
  const inspectedPipe = useShellUiSelector(store, selectInspectedPipe);
  const pendingFolderDrop = useShellUiSelector(store, selectPendingFolderDrop);

  return React.useMemo<ShellUi<TDiscovery, TContextMenu>>(
    () => ({
      ...store.actions,
      collapsedAppendices,
      configSections,
      canvasUpload: null,
      libraryOpen: false,
      libraryInsertAt,
      shapesMenuOpen: false,
      contextualDiscovery,
      inspectedPipe,
      canvasMenu: null,
      pendingConnectionRoute: null,
      pendingFolderDrop,
      runsTarget: null,
    }),
    [
      collapsedAppendices,
      configSections,
      contextualDiscovery,
      inspectedPipe,
      libraryInsertAt,
      pendingFolderDrop,
      store.actions,
    ],
  );
}
