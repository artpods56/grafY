"use client";

import * as React from "react";

import { useEffectReducer } from "@/lib/state/use-effect-reducer";
import type { PendingConnectionRoute } from "../../authoring/ConnectionRouteDialog";
import type { XYPosition } from "../../authoring/types";
import {
  initialShellUiState,
  shellUiReducer,
  type InspectedPipeState,
  type PendingFolderDropState,
  type RunsDrawerTarget,
  type ShellUiAction,
  type ShellUiEffect,
  type ShellUiState,
} from "./shell-ui-reducer";

export interface ShellUiDeps {
  /** Opening a canvas popover also shuts the grid panels (lab, clean-up). */
  readonly onCloseGridPanel: () => void;
}

/**
 * The React side of {@link shellUiReducer}: state plus one named setter per
 * action, so the canvas controller and the dialogs read like they did when
 * this state lived in the authoring hook.
 */
export function useShellUi<TDiscovery = unknown, TContextMenu = unknown>({
  onCloseGridPanel,
}: ShellUiDeps) {
  const stateRef = React.useRef<ShellUiState<TDiscovery, TContextMenu>>(
    initialShellUiState<TDiscovery, TContextMenu>(),
  );
  const closeGridPanelRef = React.useRef(onCloseGridPanel);
  React.useLayoutEffect(() => {
    closeGridPanelRef.current = onCloseGridPanel;
  }, [onCloseGridPanel]);

  const reducer = React.useCallback(
    (
      state: ShellUiState<TDiscovery, TContextMenu>,
      action: ShellUiAction<TDiscovery, TContextMenu>,
      exec: (effect: ShellUiEffect) => void,
    ) => {
      const next = shellUiReducer<TDiscovery, TContextMenu>(
        state,
        action,
        exec,
      );
      stateRef.current = next;
      return next;
    },
    [],
  );
  const runEffect = React.useCallback((effect: ShellUiEffect) => {
    switch (effect.kind) {
      case "closeGridPanel":
        closeGridPanelRef.current();
        return;
    }
  }, []);
  const [state, dispatch] = useEffectReducer(
    reducer,
    () => stateRef.current,
    runEffect,
  );

  const toggleAppendix = React.useCallback(
    (cardId: string) => dispatch({ kind: "toggleAppendix", cardId }),
    [dispatch],
  );
  const setConfigSection = React.useCallback(
    (cardId: string, sectionKey: string, open: boolean) =>
      dispatch({ kind: "setConfigSection", cardId, sectionKey, open }),
    [dispatch],
  );
  const setCanvasUpload = React.useCallback(
    (status: string | null) => dispatch({ kind: "setCanvasUpload", status }),
    [dispatch],
  );
  const toggleLibrary = React.useCallback(
    (insertAt?: XYPosition | null) =>
      dispatch({ kind: "toggleLibrary", insertAt }),
    [dispatch],
  );
  const setLibraryOpen = React.useCallback(
    (open: boolean, insertAt?: XYPosition | null) =>
      dispatch({ kind: "setLibraryOpen", open, insertAt }),
    [dispatch],
  );
  const toggleShapesMenu = React.useCallback(
    () => dispatch({ kind: "toggleShapesMenu" }),
    [dispatch],
  );
  const setShapesMenuOpen = React.useCallback(
    (open: boolean) => dispatch({ kind: "setShapesMenuOpen", open }),
    [dispatch],
  );
  const openContextualDiscovery = React.useCallback(
    (session: TDiscovery) =>
      dispatch({ kind: "openContextualDiscovery", session }),
    [dispatch],
  );
  const closeContextualDiscovery = React.useCallback(
    () => dispatch({ kind: "closeContextualDiscovery" }),
    [dispatch],
  );
  const toggleInspectedPipe = React.useCallback(
    (graphId: string | null, pipeId: string, anchor: XYPosition) =>
      dispatch({ kind: "toggleInspectedPipe", graphId, pipeId, anchor }),
    [dispatch],
  );
  const closeInspectedPipe = React.useCallback(
    () => dispatch({ kind: "closeInspectedPipe" }),
    [dispatch],
  );
  const pruneInspectedPipes = React.useCallback(
    (pipeIds: readonly string[]) =>
      dispatch({ kind: "pruneInspectedPipes", pipeIds }),
    [dispatch],
  );
  const openContextMenu = React.useCallback(
    (request: TContextMenu) => dispatch({ kind: "openContextMenu", request }),
    [dispatch],
  );
  const closeContextMenu = React.useCallback(
    () => dispatch({ kind: "closeContextMenu" }),
    [dispatch],
  );
  const closeCanvasPopovers = React.useCallback(
    (closeExternal?: boolean) =>
      dispatch({ kind: "closeAllPopovers", closeExternal }),
    [dispatch],
  );
  const setPendingConnectionRoute = React.useCallback<
    React.Dispatch<React.SetStateAction<PendingConnectionRoute | null>>
  >(
    (update) =>
      dispatch({
        kind: "setPendingConnectionRoute",
        route:
          typeof update === "function"
            ? update(stateRef.current.pendingConnectionRoute)
            : update,
      }),
    [dispatch],
  );
  const setPendingFolderDrop = React.useCallback(
    (drop: PendingFolderDropState | null) =>
      dispatch({ kind: "setPendingFolderDrop", drop }),
    [dispatch],
  );
  const onAuthoringBatchApplied = React.useCallback(
    () => dispatch({ kind: "authoringBatchApplied" }),
    [dispatch],
  );
  const openRuns = React.useCallback(
    (target: RunsDrawerTarget) => dispatch({ kind: "openRuns", target }),
    [dispatch],
  );
  const closeRuns = React.useCallback(
    () => dispatch({ kind: "closeRuns" }),
    [dispatch],
  );
  const resetForProject = React.useCallback(
    () => dispatch({ kind: "resetForProject" }),
    [dispatch],
  );

  const popover = state.popover;
  const libraryOpen = popover.kind === "library";
  const inspectedPipe: InspectedPipeState | null =
    popover.kind === "inspectedPipe"
      ? {
          graphId: popover.graphId,
          pipeId: popover.pipeId,
          anchor: popover.anchor,
        }
      : null;

  return {
    state,
    collapsedAppendices: state.collapsedAppendices,
    toggleAppendix,
    configSections: state.configSections,
    setConfigSection,
    canvasUpload: state.canvasUpload,
    setCanvasUpload,
    libraryOpen,
    libraryInsertAt: libraryOpen ? popover.insertAt : null,
    toggleLibrary,
    setLibraryOpen,
    shapesMenuOpen: popover.kind === "shapesMenu",
    toggleShapesMenu,
    setShapesMenuOpen,
    contextualDiscovery:
      popover.kind === "contextualDiscovery" ? popover.session : null,
    openContextualDiscovery,
    closeContextualDiscovery,
    inspectedPipe,
    toggleInspectedPipe,
    closeInspectedPipe,
    pruneInspectedPipes,
    canvasMenu: popover.kind === "contextMenu" ? popover.request : null,
    openContextMenu,
    closeContextMenu,
    closeCanvasPopovers,
    pendingConnectionRoute: state.pendingConnectionRoute,
    setPendingConnectionRoute,
    pendingFolderDrop: state.pendingFolderDrop,
    setPendingFolderDrop,
    onAuthoringBatchApplied,
    runsTarget: state.runsTarget,
    openRuns,
    closeRuns,
    resetForProject,
  };
}

export type ShellUi<TDiscovery = unknown, TContextMenu = unknown> = ReturnType<
  typeof useShellUi<TDiscovery, TContextMenu>
>;
