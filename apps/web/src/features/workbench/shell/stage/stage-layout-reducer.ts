/**
 * Stage layout as a pure state machine. The shell dispatches a `StageAction`
 * and runs the emitted effects (`sync_url`, `dismiss_url`). This module
 * imports no React, DOM, or fetch.
 *
 * Closing the Stage (`close_stage`, or the last pane) remembers the view so
 * `reopen_last` can bring it back. `prune_missing` does not: a view whose
 * panes are all gone was not a view the person closed.
 */

import type { CanvasGraph } from "@/lib/api";
import {
  type LiveToolPatch,
  isDecisionTable,
  sameLiveToolTarget,
  MAX_SPLIT_RATIO,
  MAX_STAGE_PANES,
  MIN_SPLIT_RATIO,
  type PaneDropSide,
  type PaneSource,
  type SplitAxis,
  type SplitNode,
  type StageCoordinator,
  type StageDropTarget,
  type StagePane,
  type StageView,
} from "./stage-types";

/** The share a new split opens at, and the stand-in for a ratio that is not a number. */
export const DEFAULT_SPLIT_RATIO = 0.5;

/**
 * The share a pane docked along a whole Stage edge takes when the rest of the
 * Stage holds more than one pane: a strip across the bottom, not half of it.
 */
export const ROOT_DOCK_RATIO = 0.35;

export interface StageState {
  readonly view: StageView | null;
  /** The view a close remembers. Untouched when a prune empties the Stage. */
  readonly lastView: StageView | null;
}

export const INITIAL_STAGE_STATE: StageState = {
  view: null,
  lastView: null,
};

export type StageAction =
  | {
      readonly kind: "open_single";
      readonly source: PaneSource;
      readonly paneId: string;
      readonly viewId: string;
    }
  | {
      readonly kind: "open_pair";
      readonly first: PaneSource;
      readonly second: PaneSource;
      readonly axis?: SplitAxis;
      readonly ratio?: number;
      readonly paneIds: readonly [string, string];
      readonly splitId: string;
      readonly viewId: string;
      readonly coordinator?: StageCoordinator | null;
    }
  | { readonly kind: "open_view"; readonly view: StageView }
  | {
      readonly kind: "split_pane";
      readonly targetPaneId: string;
      readonly axis: SplitAxis;
      readonly newSource: PaneSource;
      readonly newPaneId: string;
      readonly splitId: string;
      readonly ratio?: number;
    }
  | {
      readonly kind: "patch_live_tool_source";
      readonly paneId: string;
      readonly patch: LiveToolPatch;
    }
  | { readonly kind: "close_pane"; readonly paneId: string }
  | {
      readonly kind: "set_split_ratio";
      readonly splitId: string;
      readonly ratio: number;
    }
  | { readonly kind: "toggle_maximize"; readonly paneId: string }
  | { readonly kind: "activate_pane"; readonly paneId: string }
  | {
      readonly kind: "set_pane_source";
      readonly paneId: string;
      readonly source: PaneSource;
    }
  | {
      readonly kind: "set_pane_mode";
      readonly paneId: string;
      readonly mode: string | null;
    }
  | {
      readonly kind: "set_pane_filters";
      readonly paneId: string;
      readonly filters: NonNullable<StagePane["filters"]>;
    }
  | {
      readonly kind: "set_pane_columns";
      readonly paneId: string;
      readonly visibleColumns: readonly string[] | null;
    }
  | { readonly kind: "swap_panes"; readonly a: string; readonly b: string }
  | {
      /** A pane dragged by its header onto another pane or a Stage edge. */
      readonly kind: "move_pane";
      readonly sourcePaneId: string;
      readonly target: StageDropTarget;
      readonly splitId: string;
    }
  | {
      /** A new pane along a whole Stage edge: full width or full height. */
      readonly kind: "split_root";
      readonly side: PaneDropSide;
      readonly newSource: PaneSource;
      readonly newPaneId: string;
      readonly splitId: string;
      readonly ratio?: number;
    }
  | {
      readonly kind: "set_coordinator";
      readonly coordinator: StageCoordinator | null;
    }
  | {
      readonly kind: "prune_missing";
      readonly singleOutputs: ReadonlySet<string>;
      readonly projectGraphs?: readonly CanvasGraph[];
      readonly knownNodeIds: ReadonlySet<string>;
      readonly knownCardIds: ReadonlySet<string>;
    }
  | { readonly kind: "close_stage" }
  | { readonly kind: "reopen_last" }
  | {
      /** Moves a sequence review to a 0-based item, clamped to zero. */
      readonly kind: "set_review_index";
      readonly index: number;
    }
  | {
      /** Picks a compare entry, clearing the read-only history view. */
      readonly kind: "set_review_compare";
      readonly compare: string | null;
    }
  | {
      /** Drops the open and remembered view and clears a pending `?view=`. */
      readonly kind: "dismiss_stage";
    };

export type StageEffect =
  | {
      readonly kind: "sync_url";
      readonly view: StageView | null;
    }
  | { readonly kind: "dismiss_url" };

type StageExec = (effect: StageEffect) => void;

/** Leaf pane ids, first child then second. */
export function listLeafPaneIds(node: SplitNode): string[] {
  if (node.kind === "leaf") return [node.paneId];
  return [...listLeafPaneIds(node.first), ...listLeafPaneIds(node.second)];
}

/**
 * A ratio inside `[MIN_SPLIT_RATIO, MAX_SPLIT_RATIO]`. `NaN` and infinities
 * fall back to {@link DEFAULT_SPLIT_RATIO}.
 */
export function clampRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return DEFAULT_SPLIT_RATIO;
  if (ratio < MIN_SPLIT_RATIO) return MIN_SPLIT_RATIO;
  if (ratio > MAX_SPLIT_RATIO) return MAX_SPLIT_RATIO;
  return ratio;
}

/** Whether `source` still names a node or card the open Graph has. */
export function isSourceValid(
  source: PaneSource,
  knownNodeIds: ReadonlySet<string>,
  knownCardIds: ReadonlySet<string>,
  projectGraphs?: readonly CanvasGraph[],
): boolean {
  switch (source.kind) {
    case "output":
    case "node":
    case "decision-queue":
      return knownNodeIds.has(source.nodeId);
    case "live-tool": {
      if (source.graphId == null)
        return !!source.nodeId && knownNodeIds.has(source.nodeId);
      if (!projectGraphs) return true;
      return (
        projectGraphs.some((graph) => graph.id === source.graphId) &&
        (source.nodeId == null || knownNodeIds.has(source.nodeId))
      );
    }
    case "card":
      return knownCardIds.has(source.cardId);
    case "artifact":
    case "review-slot":
    case "flow":
    case "chooser":
      return true;
    default: {
      const exhaustive: never = source;
      return exhaustive;
    }
  }
}

/** The split with `id`, or null when the tree has no such split. */
export function findSplitById(
  node: SplitNode,
  id: string,
): Extract<SplitNode, { kind: "split" }> | null {
  if (node.kind === "leaf") return null;
  if (node.id === id) return node;
  return findSplitById(node.first, id) ?? findSplitById(node.second, id);
}

export function reduceStage(
  state: StageState,
  action: StageAction,
  exec: StageExec,
): StageState {
  switch (action.kind) {
    case "open_single":
      return replaceView(
        state,
        singleView(action.viewId, action.paneId, action.source),
        exec,
      );
    case "open_pair":
      return replaceView(state, pairView(action), exec);
    case "open_view":
      return replaceView(state, action.view, exec);
    case "split_pane":
      return splitPane(state, action, exec);
    case "close_pane":
      return closePane(state, action.paneId, exec);
    case "set_split_ratio":
      return setSplitRatio(state, action.splitId, action.ratio);
    case "toggle_maximize":
      return toggleMaximize(state, action.paneId);
    case "activate_pane":
      return activatePane(state, action.paneId);
    case "patch_live_tool_source": {
      const source = state.view?.panes[action.paneId]?.source;
      if (source?.kind !== "live-tool") return state;
      return setPaneSource(
        state,
        action.paneId,
        { ...source, ...action.patch },
        exec,
      );
    }
    case "set_pane_source":
      return setPaneSource(state, action.paneId, action.source, exec);
    case "set_pane_mode":
      return setPaneMode(state, action.paneId, action.mode);
    case "set_pane_filters": {
      const view = state.view;
      const pane = view?.panes[action.paneId];
      if (!view || !pane) return state;
      const { filters: _previous, ...rest } = pane;
      const next = action.filters.length
        ? { ...rest, filters: action.filters }
        : rest;
      return {
        ...state,
        view: { ...view, panes: { ...view.panes, [pane.id]: next } },
      };
    }
    case "set_pane_columns":
      return setPaneColumns(state, action.paneId, action.visibleColumns);
    case "swap_panes":
      return swapPanes(state, action.a, action.b, exec);
    case "move_pane":
      return movePane(state, action, exec);
    case "split_root":
      return splitRoot(state, action, exec);
    case "set_coordinator":
      return setCoordinator(state, action.coordinator, exec);
    case "prune_missing":
      return pruneMissing(
        state,
        action.knownNodeIds,
        action.knownCardIds,
        action.singleOutputs,
        exec,
        action.projectGraphs,
      );
    case "close_stage":
      return closeRemembering(state, exec);
    case "reopen_last":
      return reopenLast(state, exec);
    case "set_review_index": {
      const coordinator = state.view?.coordinator;
      if (coordinator?.kind !== "sequence-review") return state;
      const itemIndex = Number.isFinite(action.index)
        ? Math.max(0, Math.floor(action.index))
        : 0;
      return setCoordinator(state, { ...coordinator, itemIndex }, exec);
    }
    case "set_review_compare": {
      const coordinator = state.view?.coordinator;
      if (coordinator?.kind !== "sequence-review") return state;
      return setCoordinator(
        state,
        { ...coordinator, compare: action.compare, history: null },
        exec,
      );
    }
    case "dismiss_stage": {
      // A pending `?view=` may still need dismissing even when no view is open.
      exec({ kind: "dismiss_url" });
      if (state.view === null && state.lastView === null) return state;
      return { view: null, lastView: null };
    }
    default: {
      const exhaustive: never = action;
      return exhaustive;
    }
  }
}

function sync(exec: StageExec, view: StageView | null): void {
  exec({ kind: "sync_url", view });
}

function replaceView(
  state: StageState,
  view: StageView,
  exec: StageExec,
): StageState {
  sync(exec, view);
  return { view, lastView: state.lastView };
}

function closeRemembering(state: StageState, exec: StageExec): StageState {
  if (!state.view) return state;
  sync(exec, null);
  return { view: null, lastView: state.view };
}

/** Drop the open view and leave `lastView` as it was. */
function closeForgetting(state: StageState, exec: StageExec): StageState {
  if (!state.view) return state;
  sync(exec, null);
  return { view: null, lastView: state.lastView };
}

function singleView(
  viewId: string,
  paneId: string,
  source: PaneSource,
): StageView {
  return {
    id: viewId,
    root: { kind: "leaf", paneId },
    panes: { [paneId]: { id: paneId, source } },
    activePaneId: paneId,
    maximizedPaneId: null,
    coordinator: null,
  };
}

function pairView(
  action: Extract<StageAction, { kind: "open_pair" }>,
): StageView {
  const [firstId, secondId] = action.paneIds;
  return {
    id: action.viewId,
    root: {
      kind: "split",
      id: action.splitId,
      axis: action.axis ?? "row",
      ratio: clampRatio(action.ratio ?? DEFAULT_SPLIT_RATIO),
      first: { kind: "leaf", paneId: firstId },
      second: { kind: "leaf", paneId: secondId },
    },
    panes: {
      [firstId]: { id: firstId, source: action.first },
      [secondId]: { id: secondId, source: action.second },
    },
    activePaneId: firstId,
    maximizedPaneId: null,
    coordinator: action.coordinator ?? null,
  };
}

function splitPane(
  state: StageState,
  action: Extract<StageAction, { kind: "split_pane" }>,
  exec: StageExec,
): StageState {
  const view = state.view;
  if (!view) return state;
  if (listLeafPaneIds(view.root).length >= MAX_STAGE_PANES) return state;
  const created: SplitNode = {
    kind: "split",
    id: action.splitId,
    axis: action.axis,
    ratio: clampRatio(action.ratio ?? DEFAULT_SPLIT_RATIO),
    first: { kind: "leaf", paneId: action.targetPaneId },
    second: { kind: "leaf", paneId: action.newPaneId },
  };
  const placed = replaceLeaf(view.root, action.targetPaneId, created);
  if (!placed.found) return state;
  const next: StageView = {
    ...view,
    root: placed.node,
    panes: {
      ...view.panes,
      [action.newPaneId]: { id: action.newPaneId, source: action.newSource },
    },
    activePaneId: action.newPaneId,
    maximizedPaneId: null,
  };
  return replaceView(state, next, exec);
}

/** A candidates pane has no current record once its items table leaves. */
function withoutQueueCompanions(view: StageView, paneId: string): StageView {
  const parent = view.panes[paneId]?.source;
  if (!isDecisionTable(parent)) return view;
  const dropped = new Set<string>();
  for (const { id, source } of Object.values(view.panes)) {
    if (
      id === paneId ||
      source.kind !== "decision-queue" ||
      source.nodeId !== parent.nodeId
    )
      continue;
    if (isDecisionTable(source)) return view;
    dropped.add(id);
  }
  if (!dropped.size) return view;
  return {
    ...view,
    root: removeLeaves(view.root, dropped) ?? view.root,
    panes: omitPanes(view.panes, dropped),
    activePaneId: dropped.has(view.activePaneId) ? paneId : view.activePaneId,
    maximizedPaneId:
      view.maximizedPaneId && dropped.has(view.maximizedPaneId)
        ? null
        : view.maximizedPaneId,
    coordinator:
      view.coordinator?.kind === "decision-queue" ? null : view.coordinator,
  };
}

function closePane(
  state: StageState,
  paneId: string,
  exec: StageExec,
): StageState {
  if (!state.view) return state;
  const view = withoutQueueCompanions(state.view, paneId);
  const nextRoot = removeLeaf(view.root, paneId);
  if (nextRoot === view.root) return state;
  if (nextRoot === null) return closeRemembering(state, exec);
  const leaves = listLeafPaneIds(nextRoot);
  const activePaneId = leaves.includes(view.activePaneId)
    ? view.activePaneId
    : (siblingOf(view.root, paneId) ?? leaves[0] ?? view.activePaneId);
  const maximizedPaneId =
    view.maximizedPaneId !== null && leaves.includes(view.maximizedPaneId)
      ? view.maximizedPaneId
      : null;
  return replaceView(
    state,
    {
      ...view,
      root: nextRoot,
      panes: omitPanes(view.panes, new Set([paneId])),
      activePaneId,
      maximizedPaneId,
    },
    exec,
  );
}

/** Ratio edits stay local. They are not part of the URL. */
function setSplitRatio(
  state: StageState,
  splitId: string,
  ratio: number,
): StageState {
  const view = state.view;
  if (!view) return state;
  const root = writeRatio(view.root, splitId, clampRatio(ratio));
  if (root === view.root) return state;
  return { ...state, view: { ...view, root } };
}

function toggleMaximize(state: StageState, paneId: string): StageState {
  const view = state.view;
  if (!view || !containsLeaf(view.root, paneId)) return state;
  const maximizedPaneId = view.maximizedPaneId === paneId ? null : paneId;
  if (
    maximizedPaneId === view.maximizedPaneId &&
    view.activePaneId === paneId
  ) {
    return state;
  }
  return {
    ...state,
    view: { ...view, maximizedPaneId, activePaneId: paneId },
  };
}

function activatePane(state: StageState, paneId: string): StageState {
  const view = state.view;
  if (
    !view ||
    view.activePaneId === paneId ||
    !containsLeaf(view.root, paneId)
  ) {
    return state;
  }
  return { ...state, view: { ...view, activePaneId: paneId } };
}

function setPaneSource(
  state: StageState,
  paneId: string,
  source: PaneSource,
  exec: StageExec,
): StageState {
  const pane = state.view?.panes[paneId];
  if (!state.view || !pane || sameSource(pane.source, source)) return state;
  const view = withoutQueueCompanions(state.view, paneId);
  // Changing a lookup's destinations or follow mode keeps the same result table.
  const sameTable =
    pane.source.kind === "live-tool" &&
    source.kind === "live-tool" &&
    sameLiveToolTarget(pane.source, source) &&
    pane.source.outputPort === source.outputPort;
  const updated = { ...pane, source };
  const { filters: _filters, ...reset } = withoutVisibleColumns(updated);
  const nextPane = sameTable ? updated : reset;
  return replaceView(
    state,
    { ...view, panes: { ...view.panes, [paneId]: nextPane } },
    exec,
  );
}

function setPaneMode(
  state: StageState,
  paneId: string,
  mode: string | null,
): StageState {
  const view = state.view;
  const pane = view?.panes[paneId];
  if (!view || !pane || pane.mode === mode) return state;
  const nextPane: StagePane = { ...pane, mode };
  return {
    ...state,
    view: { ...view, panes: { ...view.panes, [paneId]: nextPane } },
  };
}

/**
 * Sets a pane's ordered visible columns. Like a mode edit, a column change
 * stays local: it is not part of the URL. A null or empty list clears the
 * key, so an unset pane and a reset one hold the same value.
 */
function setPaneColumns(
  state: StageState,
  paneId: string,
  visibleColumns: readonly string[] | null,
): StageState {
  const view = state.view;
  const pane = view?.panes[paneId];
  if (!view || !pane) return state;
  const nextColumns = visibleColumns?.length ? visibleColumns : null;
  if (sameColumns(pane.visibleColumns ?? null, nextColumns)) return state;
  const nextPane =
    nextColumns === null
      ? withoutVisibleColumns(pane)
      : { ...pane, visibleColumns: nextColumns };
  return {
    ...state,
    view: { ...view, panes: { ...view.panes, [paneId]: nextPane } },
  };
}

function sameColumns(
  a: readonly string[] | null,
  b: readonly string[] | null,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((column, index) => column === b[index]);
}

/** The pane without a `visibleColumns` key at all. */
function withoutVisibleColumns(pane: StagePane): StagePane {
  const { visibleColumns: _dropped, ...rest } = pane;
  return rest;
}

function swapPanes(
  state: StageState,
  a: string,
  b: string,
  exec: StageExec,
): StageState {
  const view = state.view;
  if (!view || a === b) return state;
  if (!containsLeaf(view.root, a) || !containsLeaf(view.root, b)) return state;
  return replaceView(
    state,
    { ...view, root: swapLeaves(view.root, a, b) },
    exec,
  );
}

/**
 * Computes the split tree after moving `sourcePaneId` onto `target`, or null
 * when the move is invalid or a no-op (e.g. already docked on that Stage edge).
 * Shared by live drag-preview and committed `move_pane` so the preview always
 * matches the exact post-drop layout.
 */
export function previewMovePaneRoot(
  root: SplitNode,
  sourcePaneId: string,
  target: StageDropTarget,
  splitId: string,
): SplitNode | null {
  if (!containsLeaf(root, sourcePaneId)) return null;
  const leafCount = listLeafPaneIds(root).length;
  if (leafCount <= 1) return null;
  if (target.kind === "pane") {
    if (target.paneId === sourcePaneId || !containsLeaf(root, target.paneId)) {
      return null;
    }
    if (target.zone === "center") {
      return swapLeaves(root, sourcePaneId, target.paneId);
    }
  }
  const rest = removeLeaf(root, sourcePaneId);
  if (rest === null) return null;
  const side = target.kind === "pane" ? target.zone : target.side;
  if (side === "center") return null;
  const placedFirst = side === "left" || side === "top";
  if (target.kind === "root" && alreadyDocked(root, sourcePaneId, side)) {
    return null;
  }
  const moved: SplitNode = { kind: "leaf", paneId: sourcePaneId };
  if (target.kind === "pane") {
    const placed = replaceLeaf(
      rest,
      target.paneId,
      dockSplit(splitId, side, DEFAULT_SPLIT_RATIO, moved, {
        kind: "leaf",
        paneId: target.paneId,
      }),
    );
    return placed.found ? placed.node : null;
  }
  return dockSplit(
    splitId,
    side,
    leafCount === 2 ? DEFAULT_SPLIT_RATIO : rootDockRatio(placedFirst),
    moved,
    rest,
  );
}

function movePane(
  state: StageState,
  action: Extract<StageAction, { kind: "move_pane" }>,
  exec: StageExec,
): StageState {
  const view = state.view;
  const { sourcePaneId, target, splitId } = action;
  if (!view || !view.panes[sourcePaneId]) return state;
  if (target.kind === "pane" && !view.panes[target.paneId]) return state;
  const root = previewMovePaneRoot(view.root, sourcePaneId, target, splitId);
  if (root === null) return state;
  return replaceView(
    state,
    { ...view, root, activePaneId: sourcePaneId, maximizedPaneId: null },
    exec,
  );
}

function splitRoot(
  state: StageState,
  action: Extract<StageAction, { kind: "split_root" }>,
  exec: StageExec,
): StageState {
  const view = state.view;
  if (!view || view.panes[action.newPaneId]) return state;
  if (listLeafPaneIds(view.root).length >= MAX_STAGE_PANES) return state;
  const placedFirst = action.side === "left" || action.side === "top";
  const root = dockSplit(
    action.splitId,
    action.side,
    clampRatio(action.ratio ?? rootDockRatio(placedFirst)),
    { kind: "leaf", paneId: action.newPaneId },
    view.root,
  );
  return replaceView(
    state,
    {
      ...view,
      root,
      panes: {
        ...view.panes,
        [action.newPaneId]: { id: action.newPaneId, source: action.newSource },
      },
      activePaneId: action.newPaneId,
      maximizedPaneId: null,
    },
    exec,
  );
}

/** Whether `paneId` already runs along the whole `side` of the Stage. */
function alreadyDocked(
  root: SplitNode,
  paneId: string,
  side: PaneDropSide,
): boolean {
  if (root.kind !== "split") return false;
  if (root.axis !== (side === "left" || side === "right" ? "row" : "col")) {
    return false;
  }
  const edge = side === "left" || side === "top" ? root.first : root.second;
  return edge.kind === "leaf" && edge.paneId === paneId;
}

/**
 * The first child's share that leaves a docked pane {@link ROOT_DOCK_RATIO}
 * of the Stage, whichever side it docks on.
 */
function rootDockRatio(placedFirst: boolean): number {
  return placedFirst ? ROOT_DOCK_RATIO : 1 - ROOT_DOCK_RATIO;
}

/**
 * A split that puts `placed` on `side` of `other`: left and right cut a row,
 * top and bottom a column, and left or top puts `placed` first. `ratio` is
 * always the first child's share.
 */
function dockSplit(
  id: string,
  side: PaneDropSide,
  ratio: number,
  placed: SplitNode,
  other: SplitNode,
): SplitNode {
  const placedFirst = side === "left" || side === "top";
  return {
    kind: "split",
    id,
    axis: side === "left" || side === "right" ? "row" : "col",
    ratio: clampRatio(ratio),
    first: placedFirst ? placed : other,
    second: placedFirst ? other : placed,
  };
}

function setCoordinator(
  state: StageState,
  coordinator: StageCoordinator | null,
  exec: StageExec,
): StageState {
  const view = state.view;
  if (!view || sameCoordinator(view.coordinator, coordinator)) return state;
  const next: StageView = { ...view, coordinator };
  if (sequenceReviewAddressChanged(view.coordinator, coordinator)) {
    sync(exec, next);
  }
  return { ...state, view: next };
}

function pruneMissing(
  state: StageState,
  knownNodeIds: ReadonlySet<string>,
  knownCardIds: ReadonlySet<string>,
  singleOutputs: ReadonlySet<string>,
  exec: StageExec,
  projectGraphs?: readonly CanvasGraph[],
): StageState {
  const view = state.view;
  if (!view) return state;
  const coordinator =
    view.coordinator && knownNodeIds.has(view.coordinator.nodeId)
      ? view.coordinator
      : null;
  if (
    coordinator?.kind === "sequence-review" &&
    singleOutputs.has(`${coordinator.nodeId}:${coordinator.port}`)
  ) {
    const { nodeId, port } = coordinator;
    return replaceView(
      state,
      singleView(view.id, view.activePaneId, { kind: "output", nodeId, port }),
      exec,
    );
  }
  const dropped = new Set<string>();
  for (const [paneId, pane] of Object.entries(view.panes)) {
    if (
      (pane.source.kind === "review-slot" &&
        coordinator !== view.coordinator) ||
      !isSourceValid(pane.source, knownNodeIds, knownCardIds, projectGraphs)
    ) {
      dropped.add(paneId);
    }
  }
  if (dropped.size === 0 && coordinator === view.coordinator) return state;
  const root = removeLeaves(view.root, dropped);
  if (root === null) return closeForgetting(state, exec);
  const leaves = listLeafPaneIds(root);
  const activePaneId = leaves.includes(view.activePaneId)
    ? view.activePaneId
    : (leaves[0] ?? view.activePaneId);
  const maximizedPaneId =
    view.maximizedPaneId !== null && leaves.includes(view.maximizedPaneId)
      ? view.maximizedPaneId
      : null;
  return replaceView(
    state,
    {
      ...view,
      root,
      panes: omitPanes(view.panes, dropped),
      activePaneId,
      maximizedPaneId,
      coordinator,
    },
    exec,
  );
}

function reopenLast(state: StageState, exec: StageExec): StageState {
  if (state.view !== null || state.lastView === null) return state;
  sync(exec, state.lastView);
  return { view: state.lastView, lastView: state.lastView };
}

function replaceLeaf(
  node: SplitNode,
  paneId: string,
  replacement: SplitNode,
): { readonly node: SplitNode; readonly found: boolean } {
  if (node.kind === "leaf") {
    if (node.paneId !== paneId) return { node, found: false };
    return { node: replacement, found: true };
  }
  const first = replaceLeaf(node.first, paneId, replacement);
  if (first.found) {
    return { node: { ...node, first: first.node }, found: true };
  }
  const second = replaceLeaf(node.second, paneId, replacement);
  if (second.found) {
    return { node: { ...node, second: second.node }, found: true };
  }
  return { node, found: false };
}

/** The tree with `paneId` removed. The parent split collapses onto the sibling. */
function removeLeaf(node: SplitNode, paneId: string): SplitNode | null {
  if (node.kind === "leaf") return node.paneId === paneId ? null : node;
  const first = removeLeaf(node.first, paneId);
  const second = removeLeaf(node.second, paneId);
  if (first === null) return second;
  if (second === null) return first;
  if (first === node.first && second === node.second) return node;
  return { ...node, first, second };
}

function removeLeaves(
  node: SplitNode,
  dropped: ReadonlySet<string>,
): SplitNode | null {
  if (node.kind === "leaf") return dropped.has(node.paneId) ? null : node;
  const first = removeLeaves(node.first, dropped);
  const second = removeLeaves(node.second, dropped);
  if (first === null) return second;
  if (second === null) return first;
  if (first === node.first && second === node.second) return node;
  return { ...node, first, second };
}

function writeRatio(
  node: SplitNode,
  splitId: string,
  ratio: number,
): SplitNode {
  if (node.kind === "leaf") return node;
  const first = writeRatio(node.first, splitId, ratio);
  const second = writeRatio(node.second, splitId, ratio);
  const nextRatio = node.id === splitId ? ratio : node.ratio;
  if (
    first === node.first &&
    second === node.second &&
    nextRatio === node.ratio
  ) {
    return node;
  }
  return { ...node, first, second, ratio: nextRatio };
}

function swapLeaves(node: SplitNode, a: string, b: string): SplitNode {
  if (node.kind === "leaf") {
    if (node.paneId === a) return { kind: "leaf", paneId: b };
    if (node.paneId === b) return { kind: "leaf", paneId: a };
    return node;
  }
  const first = swapLeaves(node.first, a, b);
  const second = swapLeaves(node.second, a, b);
  if (first === node.first && second === node.second) return node;
  return { ...node, first, second };
}

function containsLeaf(node: SplitNode, paneId: string): boolean {
  if (node.kind === "leaf") return node.paneId === paneId;
  return containsLeaf(node.first, paneId) || containsLeaf(node.second, paneId);
}

function firstLeafId(node: SplitNode): string {
  if (node.kind === "leaf") return node.paneId;
  return firstLeafId(node.first);
}

/** The pane that takes `paneId`'s place when its parent split collapses. */
function siblingOf(node: SplitNode, paneId: string): string | null {
  if (node.kind === "leaf") return null;
  if (node.first.kind === "leaf" && node.first.paneId === paneId) {
    return firstLeafId(node.second);
  }
  if (node.second.kind === "leaf" && node.second.paneId === paneId) {
    return firstLeafId(node.first);
  }
  if (containsLeaf(node.first, paneId)) return siblingOf(node.first, paneId);
  if (containsLeaf(node.second, paneId)) return siblingOf(node.second, paneId);
  return null;
}

function omitPanes(
  panes: Readonly<Record<string, StagePane>>,
  dropped: ReadonlySet<string>,
): Readonly<Record<string, StagePane>> {
  const next: Record<string, StagePane> = {};
  for (const [id, pane] of Object.entries(panes)) {
    if (dropped.has(id)) continue;
    const { source } = pane;
    if (
      source.kind === "live-tool" &&
      source.targetMapPaneIds?.some((target) => dropped.has(target))
    ) {
      next[id] = {
        ...pane,
        source: {
          ...source,
          targetMapPaneIds: source.targetMapPaneIds.filter(
            (target) => !dropped.has(target),
          ),
        },
      };
    } else next[id] = pane;
  }
  return next;
}

function sameSource(a: PaneSource, b: PaneSource): boolean {
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case "card":
      return b.kind === "card" && a.cardId === b.cardId;
    case "node":
      return b.kind === "node" && a.nodeId === b.nodeId;
    case "output":
      return (
        b.kind === "output" &&
        a.nodeId === b.nodeId &&
        a.port === b.port &&
        (a.historyId ?? null) === (b.historyId ?? null)
      );
    case "artifact":
      return (
        b.kind === "artifact" &&
        a.ref.artifact_id === b.ref.artifact_id &&
        a.ref.artifact_type === b.ref.artifact_type &&
        a.ref.schema_version === b.ref.schema_version &&
        (a.ref.content_hash ?? null) === (b.ref.content_hash ?? null) &&
        (a.title ?? null) === (b.title ?? null)
      );
    case "review-slot":
      return b.kind === "review-slot" && a.role === b.role;
    case "decision-queue":
      return (
        b.kind === "decision-queue" &&
        a.nodeId === b.nodeId &&
        a.role === b.role
      );
    case "live-tool":
      return (
        b.kind === "live-tool" &&
        sameLiveToolTarget(a, b) &&
        (a.paused ?? false) === (b.paused ?? false) &&
        (a.outputPort ?? null) === (b.outputPort ?? null) &&
        (a.queryNameColumn ?? null) === (b.queryNameColumn ?? null) &&
        (a.queryLonColumn ?? null) === (b.queryLonColumn ?? null) &&
        (a.queryLatColumn ?? null) === (b.queryLatColumn ?? null) &&
        (a.queryIgnoreCoordinates ?? false) ===
          (b.queryIgnoreCoordinates ?? false) &&
        (a.outputIdColumn ?? null) === (b.outputIdColumn ?? null) &&
        (a.outputLabelColumn ?? null) === (b.outputLabelColumn ?? null) &&
        (a.outputLonColumn ?? null) === (b.outputLonColumn ?? null) &&
        (a.outputLatColumn ?? null) === (b.outputLatColumn ?? null) &&
        JSON.stringify(a.targetMapPaneIds ?? null) ===
          JSON.stringify(b.targetMapPaneIds ?? null)
      );
    case "flow":
      return b.kind === "flow";
    case "chooser":
      return (
        b.kind === "chooser" &&
        (a.originPaneId ?? null) === (b.originPaneId ?? null) &&
        (a.originArtifactId ?? null) === (b.originArtifactId ?? null)
      );
    default: {
      const exhaustive: never = a;
      return exhaustive;
    }
  }
}

function sameCoordinator(
  a: StageCoordinator | null,
  b: StageCoordinator | null,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === "decision-queue" && b.kind === "decision-queue") {
    return a.nodeId === b.nodeId;
  }
  if (a.kind === "sequence-review" && b.kind === "sequence-review") {
    return (
      a.nodeId === b.nodeId &&
      a.port === b.port &&
      a.itemIndex === b.itemIndex &&
      a.compare === b.compare &&
      a.history === b.history
    );
  }
  return false;
}

/** The URL cares about sequence-review's address, not a decision queue's node. */
function sequenceReviewAddressChanged(
  prev: StageCoordinator | null,
  next: StageCoordinator | null,
): boolean {
  const before = sequenceReviewAddress(prev);
  const after = sequenceReviewAddress(next);
  if (before === null || after === null) return before !== after;
  return (
    before.nodeId !== after.nodeId ||
    before.port !== after.port ||
    before.itemIndex !== after.itemIndex ||
    before.compare !== after.compare ||
    before.history !== after.history
  );
}

function sequenceReviewAddress(coordinator: StageCoordinator | null): {
  nodeId: string;
  port: string;
  itemIndex: number;
  compare: string | null;
  history: string | null;
} | null {
  if (coordinator?.kind !== "sequence-review") return null;
  return {
    nodeId: coordinator.nodeId,
    port: coordinator.port,
    itemIndex: coordinator.itemIndex,
    compare: coordinator.compare,
    history: coordinator.history,
  };
}
