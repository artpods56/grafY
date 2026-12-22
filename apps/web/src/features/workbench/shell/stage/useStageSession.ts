"use client";

import * as React from "react";

import type { GraphDefinition } from "@/lib/api";
import { hrefWithParams } from "@/lib/url/history-param";
import { createUuid } from "../../authoring/uuid";
import {
  reduceStage,
  type StageAction,
  type StageEffect,
  type StageState,
} from "./stage-layout-reducer";
import {
  parseStageUrl,
  parseStageViewId,
  serializeStageUrl,
} from "./stage-route";
import {
  DECISION_QUEUE_MAP_SPLIT_RATIO,
  MAX_STAGE_PANES,
  type LiveToolPatch,
  type PaneDropSide,
  type PaneSource,
  type SplitAxis,
  type StageCoordinator,
  type StageDropTarget,
  type StageView,
} from "./stage-types";
import {
  isSavedViewId,
  presentationToStageView,
  type SavedPresentationView,
  type SavedSyncMode,
} from "./stage-views-adapter";
import { useStageRoute } from "./use-stage-route";

export interface UseStageSessionOptions {
  /** Older projects can use the same saved view id in two definitions. */
  readonly graphId?: string | null;
  readonly projectGraphs?: readonly GraphDefinition[];
  readonly knownNodeIds: ReadonlySet<string>;
  readonly knownCardIds: ReadonlySet<string>;
  /** True once the active Graph document has loaded (prevents pruning before nodes/cards exist). */
  readonly graphReady: boolean;
  readonly singleOutputs?: ReadonlySet<string>;
  /** Optional classifier for legacy `?focus=<id>` URLs. */
  readonly resolveLegacyFocusKind?: (id: string) => "card" | "node";
  /** Called when a deep-linked URL pointed to a missing step/card/view and Stage closed. */
  readonly onMissingTarget?: () => void;
  /** The open Graph's saved views; `?view=<id>` resolves against them once `graphReady`. */
  readonly savedViews?: readonly SavedPresentationView[];
  /**
   * A saved view opened, from `openSavedView` or from the URL (a deep link,
   * Back or Forward). The caller restores its panes' sync modes.
   */
  readonly onSavedViewOpened?: (
    saved: SavedPresentationView,
    syncModes: Readonly<Record<string, SavedSyncMode>>,
  ) => void;
  /**
   * Optional guard invoked on browser Back/Forward (`popstate`) before the new
   * URL replaces the open Stage. Returning `true` keeps the current Stage
   * mounted and restores its URL until the caller invokes `proceed()`.
   */
  readonly guardUrlChange?: (transition: {
    readonly currentView: StageView | null;
    readonly nextView: StageView | null;
    readonly nextUrlViewId: string | null;
    readonly proceed: () => void;
  }) => boolean;
}

export interface OpenPairOptions {
  readonly axis?: SplitAxis;
  readonly ratio?: number;
  readonly coordinator?: StageCoordinator | null;
  readonly title?: string;
}

export interface SequenceReviewTarget {
  readonly nodeId: string;
  readonly port: string;
  readonly itemIndex?: number;
  readonly compare?: string | null;
  readonly history?: string | null;
}

export interface StageSession {
  readonly view: StageView | null;
  readonly lastView: StageView | null;
  readonly isOpen: boolean;
  openSingle(source: PaneSource, title?: string): void;
  openPair(
    first: PaneSource,
    second: PaneSource,
    options?: OpenPairOptions,
  ): void;
  openSequenceReview(target: SequenceReviewTarget): void;
  /**
   * The decision queue of one `table.apply_decisions` step, beside a map when
   * the Graph has one to open. One view, one URL write, one reload.
   */
  openDecisionQueue(nodeId: string, companionSource?: PaneSource | null): void;
  openCardsOrNodes(sources: readonly PaneSource[]): void;
  /** Open a saved view as it was saved (also a reset of local tweaks); writes `?view=<id>`. */
  openSavedView(saved: SavedPresentationView): void;
  splitPane(
    targetPaneId: string,
    axis: SplitAxis,
    newSource: PaneSource,
    ratio?: number,
  ): void;
  /** Moves a pane dragged by its header onto another pane or a Stage edge. */
  movePane(sourcePaneId: string, target: StageDropTarget): void;
  /** Opens `source` along a whole Stage edge: full width or full height. */
  splitRoot(side: PaneDropSide, source: PaneSource, ratio?: number): void;
  patchLiveToolSource(paneId: string, patch: LiveToolPatch): void;
  closePane(paneId: string): void;
  setSplitRatio(splitId: string, ratio: number): void;
  toggleMaximize(paneId: string): void;
  activatePane(paneId: string): void;
  setPaneSource(paneId: string, source: PaneSource): void;
  setPaneMode(paneId: string, mode: string | null): void;
  setPaneColumns(
    paneId: string,
    visibleColumns: readonly string[] | null,
  ): void;
  swapPanes(a: string, b: string): void;
  setCoordinator(coordinator: StageCoordinator | null): void;
  closeStage(): void;
  /** True when `lastView` existed and reopened. False tells Workbench to open a default view. */
  reopenLast(): boolean;
  /** Moves the open sequence review to a 0-based item (clamped at zero). */
  setReviewIndex(index: number): void;
  /** Sets the compare entry of the open sequence review, clearing history. */
  setReviewCompare(compare: string | null): void;
  /** Closes Stage and drops `lastView`. A Graph switch uses this. */
  dismissStage(): void;
}

/** The URL serialization of a view. Split ratios and pane ids are not part of it. */
function stageUrlKey(view: StageView | null): string {
  const params = serializeStageUrl(view);
  return Object.keys(params)
    .sort()
    .map((key) => `${key}=${params[key] ?? ""}`)
    .join("&");
}

/**
 * Take `urlView` as the open stage. A matching serialization keeps the
 * in-memory view, so a URL this hook just wrote does not reset pane ids.
 * Closing from the outside remembers the view, the same as `close_stage`.
 */
function ignoreEffect(_effect: StageEffect): void {}

/**
 * A `?view=` that does not resolve yet keys apart from one that does, so the
 * moment the saved views arrive counts as a URL change and is adopted.
 */
function routeKey(urlViewId: string | null, urlView: StageView | null): string {
  if (urlViewId !== null && urlView === null) return `pending:${urlViewId}`;
  return stageUrlKey(urlView);
}

function adoptUrl(
  prev: StageState,
  urlView: StageView | null,
  urlViewId: string | null,
): StageState {
  // An unresolved saved view neither opens nor closes anything: it is still
  // loading, it was saved a moment ago, or it is gone and gets cleared.
  if (urlViewId !== null && urlView === null) return prev;
  if (stageUrlKey(prev.view) === stageUrlKey(urlView)) return prev;
  if (urlView === null) return { view: null, lastView: prev.view };
  return { view: urlView, lastView: prev.lastView };
}

/**
 * React adapter for `reduceStage` and `useStageRoute`.
 *
 * User actions run the reducer and its `sync_url` effect. A browser Back or
 * Forward, or any other search change, replaces the open view only when the
 * URL serialization differs, and that adoption does not write the URL again.
 * Pruning waits until `graphReady` and never runs in an effect, so a missing
 * target cannot bounce the stage back open before the URL catches up.
 */
export function useStageSession(options: UseStageSessionOptions): StageSession {
  const {
    knownNodeIds,
    knownCardIds,
    graphReady,
    resolveLegacyFocusKind,
    onMissingTarget,
    savedViews,
    onSavedViewOpened,
    guardUrlChange,
  } = options;

  // Until the Graph has loaded, its saved views are not known: `?view=` waits
  // instead of reading as a view that does not exist.
  const resolveSavedView = React.useMemo(
    () =>
      graphReady
        ? (viewId: string) =>
            savedViews?.find((saved) => saved.id === viewId) ?? null
        : undefined,
    [graphReady, savedViews],
  );
  const route = useStageRoute(resolveLegacyFocusKind, resolveSavedView);
  const urlView = route.urlView;
  const urlViewId = route.urlViewId;
  const urlKey = routeKey(urlViewId, urlView);

  const [state, setState] = React.useState<StageState>(() => ({
    view: urlView,
    lastView: null,
  }));
  const [openedSaved, setOpenedSaved] = React.useState<{
    readonly viewId: string;
    readonly epoch: number;
  } | null>(() =>
    urlView !== null && isSavedViewId(urlView.id)
      ? { viewId: urlView.id, epoch: 1 }
      : null,
  );
  const [missingViewId, setMissingViewId] = React.useState<string | null>(null);
  const [trackedUrlKey, setTrackedUrlKey] = React.useState(urlKey);
  const [resolvedGraph, setResolvedGraph] = React.useState(options.graphId);
  const [popEpoch, setPopEpoch] = React.useState(0);
  const [appliedPop, setAppliedPop] = React.useState(0);
  const [missingEpoch, setMissingEpoch] = React.useState(0);

  let nextState = state;
  let nextTracked = trackedUrlKey;
  let nextAppliedPop = appliedPop;
  let reportMissing = false;

  if (urlKey !== trackedUrlKey) {
    nextTracked = urlKey;
    nextState = adoptUrl(nextState, urlView, urlViewId);
  }
  if (popEpoch !== appliedPop) {
    nextAppliedPop = popEpoch;
    nextState = adoptUrl(nextState, urlView, urlViewId);
  }
  if (graphReady && resolvedGraph !== options.graphId) {
    setResolvedGraph(options.graphId);
    if (urlViewId !== null && urlView !== null) {
      nextState = { view: urlView, lastView: null };
    }
  }
  const adoptedView = nextState.view;
  const adoptedSaved =
    adoptedView !== state.view &&
    adoptedView !== null &&
    isSavedViewId(adoptedView.id) &&
    stageUrlKey(adoptedView) === stageUrlKey(urlView);
  // A `?view=` the loaded Graph does not hold, and that this session did not
  // just open (a save still on its way echoes the same id), is cleared once.
  const savedViewMissing =
    graphReady &&
    urlViewId !== null &&
    urlView === null &&
    nextState.view?.id !== urlViewId;
  if (graphReady && nextState.view !== null) {
    const open = nextState;
    const pruned = reduceStage(
      open,
      {
        kind: "prune_missing",
        singleOutputs: options.singleOutputs ?? new Set(),
        knownNodeIds,
        knownCardIds,
        projectGraphs: options.projectGraphs,
      },
      ignoreEffect,
    );
    if (pruned !== open) {
      nextState = pruned;
      reportMissing = pruned.view === null;
    }
  }

  if (nextTracked !== trackedUrlKey) setTrackedUrlKey(nextTracked);
  if (nextAppliedPop !== appliedPop) setAppliedPop(nextAppliedPop);
  if (nextState !== state) setState(nextState);
  if (reportMissing) setMissingEpoch((epoch) => epoch + 1);
  if (adoptedSaved) {
    setOpenedSaved((prev) => ({
      viewId: adoptedView.id,
      epoch: (prev?.epoch ?? 0) + 1,
    }));
  }
  if (savedViewMissing && missingViewId !== urlViewId) {
    setMissingViewId(urlViewId);
  } else if (!savedViewMissing && missingViewId !== null) {
    setMissingViewId(null);
  }

  const stateRef = React.useRef(state);
  const syncRef = React.useRef(route.syncView);
  const dismissRef = React.useRef(route.dismiss);
  const onMissingRef = React.useRef(onMissingTarget);
  const resolveRef = React.useRef(resolveLegacyFocusKind);
  const resolveSavedRef = React.useRef(resolveSavedView);
  const savedViewsRef = React.useRef(savedViews);
  const onSavedOpenedRef = React.useRef(onSavedViewOpened);
  const guardUrlChangeRef = React.useRef(guardUrlChange);
  const syncedKeyRef = React.useRef<string | null>(null);

  React.useLayoutEffect(() => {
    stateRef.current = state;
    syncRef.current = route.syncView;
    dismissRef.current = route.dismiss;
    onMissingRef.current = onMissingTarget;
    resolveRef.current = resolveLegacyFocusKind;
    resolveSavedRef.current = resolveSavedView;
    savedViewsRef.current = savedViews;
    onSavedOpenedRef.current = onSavedViewOpened;
    guardUrlChangeRef.current = guardUrlChange;
  }, [
    guardUrlChange,
    onMissingTarget,
    onSavedViewOpened,
    resolveLegacyFocusKind,
    resolveSavedView,
    route.dismiss,
    route.syncView,
    savedViews,
    state,
  ]);

  const applyDeferredUrl = React.useCallback(
    (nextView: StageView | null, nextUrlViewId: string | null) => {
      const current = stateRef.current;
      const adopted = adoptUrl(current, nextView, nextUrlViewId);
      const nextUrl = hrefWithParams(
        window.location.href,
        serializeStageUrl(adopted.view),
      );
      window.history.replaceState(null, "", nextUrl);
      syncedKeyRef.current = stageUrlKey(adopted.view);
      if (adopted !== current) {
        stateRef.current = adopted;
        setState(adopted);
      }
    },
    [],
  );

  React.useEffect(() => {
    const onPop = () => {
      const guard = guardUrlChangeRef.current;
      if (guard && stateRef.current.view !== null) {
        const params = new URL(window.location.href).searchParams;
        const nextView = parseStageUrl(
          params,
          resolveRef.current,
          resolveSavedRef.current,
        );
        const nextUrlViewId = parseStageViewId(params);
        if (stageUrlKey(stateRef.current.view) !== stageUrlKey(nextView)) {
          const blocked = guard({
            currentView: stateRef.current.view,
            nextView,
            nextUrlViewId,
            proceed: () => applyDeferredUrl(nextView, nextUrlViewId),
          });
          if (blocked) {
            const restoredUrl = hrefWithParams(
              window.location.href,
              serializeStageUrl(stateRef.current.view),
            );
            window.history.replaceState(null, "", restoredUrl);
            syncedKeyRef.current = stageUrlKey(stateRef.current.view);
            return;
          }
        }
      }
      setPopEpoch((epoch) => epoch + 1);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [applyDeferredUrl]);

  React.useEffect(() => {
    const stateKey = stageUrlKey(state.view);
    if (syncedKeyRef.current === stateKey) return;
    const live = parseStageUrl(
      new URL(window.location.href).searchParams,
      resolveRef.current,
      resolveSavedRef.current,
    );
    if (stageUrlKey(live) === stateKey) {
      syncedKeyRef.current = stateKey;
      return;
    }
    syncedKeyRef.current = stateKey;
    syncRef.current(state.view);
  }, [state.view]);

  React.useEffect(() => {
    if (missingEpoch === 0) return;
    onMissingRef.current?.();
  }, [missingEpoch]);

  React.useEffect(() => {
    if (missingViewId === null) return;
    dismissRef.current();
    onMissingRef.current?.();
  }, [missingViewId]);

  React.useEffect(() => {
    if (openedSaved === null) return;
    const saved = savedViewsRef.current?.find(
      (candidate) => candidate.id === openedSaved.viewId,
    );
    if (saved) {
      onSavedOpenedRef.current?.(
        saved,
        presentationToStageView(saved).syncModes,
      );
    }
  }, [openedSaved]);

  const dispatch = React.useCallback((action: StageAction) => {
    const effects: StageEffect[] = [];
    const prev = stateRef.current;
    const next = reduceStage(prev, action, (effect) => {
      effects.push(effect);
    });
    stateRef.current = next;
    if (next !== prev) setState(next);
    for (const effect of effects) {
      if (effect.kind === "sync_url") {
        syncedKeyRef.current = stageUrlKey(effect.view);
        syncRef.current(effect.view);
      } else if (effect.kind === "dismiss_url") {
        syncedKeyRef.current = stageUrlKey(null);
        dismissRef.current();
      } else {
        const exhaustive: never = effect;
        return exhaustive;
      }
    }
  }, []);

  const stampTitle = React.useCallback(
    (title: string | undefined) => {
      if (title === undefined) return;
      const view = stateRef.current.view;
      if (!view || view.title === title) return;
      dispatch({ kind: "open_view", view: { ...view, title } });
    },
    [dispatch],
  );

  const openSingle = React.useCallback(
    (source: PaneSource, title?: string) => {
      dispatch({
        kind: "open_single",
        source,
        paneId: createUuid(),
        viewId: createUuid(),
      });
      stampTitle(title);
    },
    [dispatch, stampTitle],
  );

  const openPair = React.useCallback(
    (first: PaneSource, second: PaneSource, options?: OpenPairOptions) => {
      dispatch({
        kind: "open_pair",
        first,
        second,
        axis: options?.axis,
        ratio: options?.ratio,
        coordinator: options?.coordinator,
        paneIds: [createUuid(), createUuid()],
        splitId: createUuid(),
        viewId: createUuid(),
      });
      stampTitle(options?.title);
    },
    [dispatch, stampTitle],
  );

  const openSequenceReview = React.useCallback(
    (target: SequenceReviewTarget) => {
      dispatch({
        kind: "open_pair",
        first: { kind: "review-slot", role: "source" },
        second: { kind: "review-slot", role: "output" },
        axis: "row",
        paneIds: [createUuid(), createUuid()],
        splitId: createUuid(),
        viewId: createUuid(),
        coordinator: {
          kind: "sequence-review",
          nodeId: target.nodeId,
          port: target.port,
          itemIndex: target.itemIndex ?? 0,
          compare: target.compare ?? null,
          history: target.history ?? null,
        },
      });
    },
    [dispatch],
  );

  const openDecisionQueue = React.useCallback(
    (nodeId: string, companionSource?: PaneSource | null) => {
      const source: PaneSource = { kind: "decision-queue", nodeId };
      const coordinator = { kind: "decision-queue", nodeId } as const;
      if (!companionSource) {
        const paneId = createUuid();
        dispatch({
          kind: "open_view",
          view: {
            id: createUuid(),
            root: { kind: "leaf", paneId },
            panes: { [paneId]: { id: paneId, source } },
            activePaneId: paneId,
            maximizedPaneId: null,
            coordinator,
          },
        });
        return;
      }
      const companionPaneId = createUuid();
      const queuePaneId = createUuid();
      dispatch({
        kind: "open_view",
        view: {
          id: createUuid(),
          root: {
            kind: "split",
            id: createUuid(),
            axis: "row",
            ratio: DECISION_QUEUE_MAP_SPLIT_RATIO,
            first: { kind: "leaf", paneId: companionPaneId },
            second: { kind: "leaf", paneId: queuePaneId },
          },
          panes: {
            [companionPaneId]: {
              id: companionPaneId,
              source: companionSource,
            },
            [queuePaneId]: { id: queuePaneId, source },
          },
          activePaneId: queuePaneId,
          maximizedPaneId: null,
          coordinator,
        },
      });
    },
    [dispatch],
  );

  const splitPane = React.useCallback(
    (
      targetPaneId: string,
      axis: SplitAxis,
      newSource: PaneSource,
      ratio?: number,
    ) => {
      dispatch({
        kind: "split_pane",
        targetPaneId,
        axis,
        newSource,
        newPaneId: createUuid(),
        splitId: createUuid(),
        ...(ratio === undefined ? {} : { ratio }),
      });
    },
    [dispatch],
  );

  const movePane = React.useCallback(
    (sourcePaneId: string, target: StageDropTarget) => {
      dispatch({
        kind: "move_pane",
        sourcePaneId,
        target,
        splitId: createUuid(),
      });
    },
    [dispatch],
  );

  const splitRoot = React.useCallback(
    (side: PaneDropSide, newSource: PaneSource, ratio?: number) => {
      dispatch({
        kind: "split_root",
        side,
        newSource,
        newPaneId: createUuid(),
        splitId: createUuid(),
        ratio,
      });
    },
    [dispatch],
  );

  const openCardsOrNodes = React.useCallback(
    (sources: readonly PaneSource[]) => {
      const limited = sources.slice(0, MAX_STAGE_PANES);
      const first = limited[0];
      if (first === undefined) return;
      if (limited.length === 1) {
        openSingle(first);
        return;
      }
      const second = limited[1];
      if (second === undefined) return;
      const firstId = createUuid();
      const secondId = createUuid();
      dispatch({
        kind: "open_pair",
        first,
        second,
        paneIds: [firstId, secondId],
        splitId: createUuid(),
        viewId: createUuid(),
      });
      let previousId = secondId;
      for (const source of limited.slice(2)) {
        const newPaneId = createUuid();
        dispatch({
          kind: "split_pane",
          targetPaneId: previousId,
          axis: "row",
          newSource: source,
          newPaneId,
          splitId: createUuid(),
        });
        previousId = newPaneId;
      }
    },
    [dispatch, openSingle],
  );

  const openSavedView = React.useCallback(
    (saved: SavedPresentationView) => {
      const opened = presentationToStageView(saved);
      dispatch({ kind: "open_view", view: opened.view });
      onSavedOpenedRef.current?.(saved, opened.syncModes);
    },
    [dispatch],
  );

  const closePane = React.useCallback(
    (paneId: string) => dispatch({ kind: "close_pane", paneId }),
    [dispatch],
  );
  const setSplitRatio = React.useCallback(
    (splitId: string, ratio: number) =>
      dispatch({ kind: "set_split_ratio", splitId, ratio }),
    [dispatch],
  );
  const toggleMaximize = React.useCallback(
    (paneId: string) => dispatch({ kind: "toggle_maximize", paneId }),
    [dispatch],
  );
  const activatePane = React.useCallback(
    (paneId: string) => dispatch({ kind: "activate_pane", paneId }),
    [dispatch],
  );
  const setPaneSource = React.useCallback(
    (paneId: string, source: PaneSource) =>
      dispatch({ kind: "set_pane_source", paneId, source }),
    [dispatch],
  );
  const patchLiveToolSource = React.useCallback(
    (paneId: string, patch: LiveToolPatch) =>
      dispatch({ kind: "patch_live_tool_source", paneId, patch }),
    [dispatch],
  );
  const setPaneMode = React.useCallback(
    (paneId: string, mode: string | null) =>
      dispatch({ kind: "set_pane_mode", paneId, mode }),
    [dispatch],
  );
  const setPaneColumns = React.useCallback(
    (paneId: string, visibleColumns: readonly string[] | null) =>
      dispatch({ kind: "set_pane_columns", paneId, visibleColumns }),
    [dispatch],
  );
  const swapPanes = React.useCallback(
    (a: string, b: string) => dispatch({ kind: "swap_panes", a, b }),
    [dispatch],
  );
  const setCoordinator = React.useCallback(
    (coordinator: StageCoordinator | null) =>
      dispatch({ kind: "set_coordinator", coordinator }),
    [dispatch],
  );
  const closeStage = React.useCallback(
    () => dispatch({ kind: "close_stage" }),
    [dispatch],
  );
  const reopenLast = React.useCallback(() => {
    const current = stateRef.current;
    if (current.view !== null || current.lastView === null) return false;
    dispatch({ kind: "reopen_last" });
    return true;
  }, [dispatch]);
  const setReviewIndex = React.useCallback(
    (index: number) => dispatch({ kind: "set_review_index", index }),
    [dispatch],
  );
  const setReviewCompare = React.useCallback(
    (compare: string | null) =>
      dispatch({ kind: "set_review_compare", compare }),
    [dispatch],
  );
  const dismissStage = React.useCallback(() => {
    dispatch({ kind: "dismiss_stage" });
  }, [dispatch]);

  return {
    view: state.view,
    lastView: state.lastView,
    isOpen: state.view !== null,
    openSingle,
    openPair,
    openSequenceReview,
    openDecisionQueue,
    openCardsOrNodes,
    openSavedView,
    splitPane,
    movePane,
    splitRoot,
    closePane,
    setSplitRatio,
    toggleMaximize,
    activatePane,
    setPaneSource,
    patchLiveToolSource,
    setPaneMode,
    setPaneColumns,
    swapPanes,
    setCoordinator,
    closeStage,
    reopenLast,
    setReviewIndex,
    setReviewCompare,
    dismissStage,
  };
}
