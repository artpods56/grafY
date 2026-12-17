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
import type { PendingConnectionRoute } from "../../authoring/ConnectionRouteDialog";
import type { XYPosition } from "../../authoring/types";

/**
 * Framework-free external store over {@link shellUiReducer}, so shell chrome
 * can subscribe to one slice (the Runs drawer, the inspected pipe) without
 * re-rendering whoever owns the state.
 *
 * `dispatch` transitions against the live state immediately, then runs the
 * emitted effects and notifies subscribers — only when the reducer returned a
 * new state (`Object.is`). A dispatch made from inside an effect or a
 * subscriber joins a FIFO queue processed by the outermost `dispatch`, so
 * nested updates stay ordered, each changed state notifies exactly once, and
 * no notification is dropped or doubled.
 */

export interface ShellUiDeps {
  /** Opening a canvas popover also shuts the grid panels (lab, clean-up). */
  readonly onCloseGridPanel: () => void;
}

/** A route given as a function is resolved against the current state. */
export type ShellUiRouteUpdater = (
  previous: PendingConnectionRoute | null,
) => PendingConnectionRoute | null;

/**
 * One named method per reducer action, mirroring `useShellUi`'s setters so a
 * caller reads the same whether it drives the store or the hook.
 */
export interface ShellUiActions<TDiscovery = unknown, TContextMenu = unknown> {
  toggleAppendix(cardId: string): void;
  setConfigSection(cardId: string, sectionKey: string, open: boolean): void;
  setCanvasUpload(status: string | null): void;
  toggleLibrary(insertAt?: XYPosition | null): void;
  setLibraryOpen(open: boolean, insertAt?: XYPosition | null): void;
  toggleShapesMenu(): void;
  setShapesMenuOpen(open: boolean): void;
  openContextualDiscovery(session: TDiscovery): void;
  closeContextualDiscovery(): void;
  toggleInspectedPipe(
    graphId: string | null,
    pipeId: string,
    anchor: XYPosition,
  ): void;
  closeInspectedPipe(): void;
  pruneInspectedPipes(pipeIds: readonly string[]): void;
  openContextMenu(request: TContextMenu): void;
  closeContextMenu(): void;
  closeCanvasPopovers(closeExternal?: boolean): void;
  setPendingConnectionRoute(
    update: PendingConnectionRoute | null | ShellUiRouteUpdater,
  ): void;
  setPendingFolderDrop(drop: PendingFolderDropState | null): void;
  onAuthoringBatchApplied(): void;
  openRuns(target: RunsDrawerTarget): void;
  closeRuns(): void;
  resetForProject(): void;
}

export interface ShellUiStore<TDiscovery = unknown, TContextMenu = unknown> {
  getState(): ShellUiState<TDiscovery, TContextMenu>;
  dispatch(action: ShellUiAction<TDiscovery, TContextMenu>): void;
  subscribe(listener: () => void): () => void;
  /** Swap the grid-panel handler without rebuilding the store or actions. */
  setOnCloseGridPanel(fn: () => void): void;
  /** Referentially stable for the lifetime of the store. */
  readonly actions: ShellUiActions<TDiscovery, TContextMenu>;
}

export function createShellUiStore<
  TDiscovery = unknown,
  TContextMenu = unknown,
>(deps?: Partial<ShellUiDeps>): ShellUiStore<TDiscovery, TContextMenu> {
  let state = initialShellUiState<TDiscovery, TContextMenu>();
  let closeGridPanel: () => void = deps?.onCloseGridPanel ?? noop;
  const listeners = new Set<() => void>();
  type QueuedEntry =
    | ShellUiAction<TDiscovery, TContextMenu>
    | ((
        current: ShellUiState<TDiscovery, TContextMenu>,
      ) => ShellUiAction<TDiscovery, TContextMenu>);
  const queue: QueuedEntry[] = [];
  let flushing = false;

  const runEffect = (effect: ShellUiEffect): void => {
    switch (effect.kind) {
      case "closeGridPanel":
        closeGridPanel();
        return;
    }
  };

  const notify = (): void => {
    for (const listener of [...listeners]) {
      if (listeners.has(listener)) listener();
    }
  };

  const enqueue = (entry: QueuedEntry): void => {
    queue.push(entry);
    if (flushing) return;
    flushing = true;
    try {
      while (queue.length > 0) {
        const item = queue.shift();
        if (item === undefined) break;
        const previous = state;
        const next = typeof item === "function" ? item(previous) : item;
        const effects: ShellUiEffect[] = [];
        const nextState = shellUiReducer<TDiscovery, TContextMenu>(
          previous,
          next,
          (effect) => {
            effects.push(effect);
          },
        );
        state = nextState;
        for (const effect of effects) runEffect(effect);
        if (!Object.is(nextState, previous)) notify();
      }
    } finally {
      queue.length = 0;
      flushing = false;
    }
  };

  const dispatch = (action: ShellUiAction<TDiscovery, TContextMenu>): void => {
    enqueue(action);
  };

  const actions: ShellUiActions<TDiscovery, TContextMenu> = {
    toggleAppendix(cardId) {
      dispatch({ kind: "toggleAppendix", cardId });
    },
    setConfigSection(cardId, sectionKey, open) {
      dispatch({ kind: "setConfigSection", cardId, sectionKey, open });
    },
    setCanvasUpload(status) {
      dispatch({ kind: "setCanvasUpload", status });
    },
    toggleLibrary(insertAt) {
      dispatch({ kind: "toggleLibrary", insertAt });
    },
    setLibraryOpen(open, insertAt) {
      dispatch({ kind: "setLibraryOpen", open, insertAt });
    },
    toggleShapesMenu() {
      dispatch({ kind: "toggleShapesMenu" });
    },
    setShapesMenuOpen(open) {
      dispatch({ kind: "setShapesMenuOpen", open });
    },
    openContextualDiscovery(session) {
      dispatch({ kind: "openContextualDiscovery", session });
    },
    closeContextualDiscovery() {
      dispatch({ kind: "closeContextualDiscovery" });
    },
    toggleInspectedPipe(graphId, pipeId, anchor) {
      dispatch({ kind: "toggleInspectedPipe", graphId, pipeId, anchor });
    },
    closeInspectedPipe() {
      dispatch({ kind: "closeInspectedPipe" });
    },
    pruneInspectedPipes(pipeIds) {
      dispatch({ kind: "pruneInspectedPipes", pipeIds });
    },
    openContextMenu(request) {
      dispatch({ kind: "openContextMenu", request });
    },
    closeContextMenu() {
      dispatch({ kind: "closeContextMenu" });
    },
    closeCanvasPopovers(closeExternal) {
      dispatch({ kind: "closeAllPopovers", closeExternal });
    },
    setPendingConnectionRoute(update) {
      if (typeof update === "function") {
        enqueue((current) => ({
          kind: "setPendingConnectionRoute",
          route: update(current.pendingConnectionRoute),
        }));
        return;
      }
      enqueue({ kind: "setPendingConnectionRoute", route: update });
    },
    setPendingFolderDrop(drop) {
      dispatch({ kind: "setPendingFolderDrop", drop });
    },
    onAuthoringBatchApplied() {
      dispatch({ kind: "authoringBatchApplied" });
    },
    openRuns(target) {
      dispatch({ kind: "openRuns", target });
    },
    closeRuns() {
      dispatch({ kind: "closeRuns" });
    },
    resetForProject() {
      dispatch({ kind: "resetForProject" });
    },
  };

  return {
    getState: () => state,
    dispatch,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setOnCloseGridPanel(fn) {
      closeGridPanel = fn;
    },
    actions,
  };
}

/**
 * Slice readers: each returns a value that is `Object.is`-stable while the
 * state it reads is unchanged, so `useSyncExternalStore` never re-renders on
 * an unrelated change. `selectInspectedPipe` derives its object once per
 * popover object and caches it in a `WeakMap`.
 */
export function selectLibraryOpen<TDiscovery, TContextMenu>(
  state: ShellUiState<TDiscovery, TContextMenu>,
): boolean {
  return state.popover.kind === "library";
}

export function selectLibraryInsertAt<TDiscovery, TContextMenu>(
  state: ShellUiState<TDiscovery, TContextMenu>,
): XYPosition | null {
  return state.popover.kind === "library" ? state.popover.insertAt : null;
}

export function selectShapesMenuOpen<TDiscovery, TContextMenu>(
  state: ShellUiState<TDiscovery, TContextMenu>,
): boolean {
  return state.popover.kind === "shapesMenu";
}

export function selectContextualDiscovery<TDiscovery, TContextMenu>(
  state: ShellUiState<TDiscovery, TContextMenu>,
): TDiscovery | null {
  return state.popover.kind === "contextualDiscovery"
    ? state.popover.session
    : null;
}

const inspectedPipeByPopover = new WeakMap<object, InspectedPipeState>();

export function selectInspectedPipe<TDiscovery, TContextMenu>(
  state: ShellUiState<TDiscovery, TContextMenu>,
): InspectedPipeState | null {
  const popover = state.popover;
  if (popover.kind !== "inspectedPipe") return null;
  const cached = inspectedPipeByPopover.get(popover);
  if (cached !== undefined) return cached;
  const derived: InspectedPipeState = {
    graphId: popover.graphId,
    pipeId: popover.pipeId,
    anchor: popover.anchor,
  };
  inspectedPipeByPopover.set(popover, derived);
  return derived;
}

export function selectCanvasMenu<TDiscovery, TContextMenu>(
  state: ShellUiState<TDiscovery, TContextMenu>,
): TContextMenu | null {
  return state.popover.kind === "contextMenu" ? state.popover.request : null;
}

export function selectCanvasUpload(
  state: ShellUiState<unknown, unknown>,
): string | null {
  return state.canvasUpload;
}

export function selectRunsTarget(
  state: ShellUiState<unknown, unknown>,
): RunsDrawerTarget | null {
  return state.runsTarget;
}

export function selectPendingConnectionRoute(
  state: ShellUiState<unknown, unknown>,
): PendingConnectionRoute | null {
  return state.pendingConnectionRoute;
}

export function selectPendingFolderDrop(
  state: ShellUiState<unknown, unknown>,
): PendingFolderDropState | null {
  return state.pendingFolderDrop;
}

export function selectCollapsedAppendices(
  state: ShellUiState<unknown, unknown>,
): ReadonlySet<string> {
  return state.collapsedAppendices;
}

export function selectConfigSections(
  state: ShellUiState<unknown, unknown>,
): ShellUiState["configSections"] {
  return state.configSections;
}

function noop(): void {}
