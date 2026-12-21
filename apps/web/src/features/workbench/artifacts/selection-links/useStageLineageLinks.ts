import * as React from "react";

import { resolveArtifactLineage } from "@/lib/api/artifacts";

import {
  EMPTY_ARTIFACT_KEY_SELECTION,
  type ArtifactKeySelection,
  type ArtifactLineageIncoming,
  type ArtifactLineageSelection,
  type ArtifactViewerInteractionContext,
  type PaneSyncMode,
} from "../artifact-interactions";
import {
  convertResolvedTarget,
  incomingLineageForPane,
  INITIAL_STAGE_LINEAGE_STATE,
  lineageTargetArtifactIds,
  reduceStageLineage,
  resolvedLineageForPane,
  syncModeForPane,
  type StageLineagePane,
} from "./stage-lineage-reducer";

/** How far the backend walks the lineage DAG; the service's own default. */
const LINEAGE_MAX_HOPS = 8;
const MAX_TARGET_ARTIFACT_IDS = 64;
/** The graph bound a resolve sends, so a large Graph keeps the body small. */
export const MAX_GRAPH_ARTIFACT_IDS = 256;

export interface UseStageLineageLinksOptions {
  readonly workspaceId: string;
  /** Every open Stage pane, with the artifact it draws when that is known. */
  readonly openPanes: readonly StageLineagePane[];
  /** The materialized artifacts of the open Graph, bounding discovery. */
  readonly graphArtifactIds: readonly string[];
}

export interface StageLineageLinks {
  syncModeFor(paneId: string): PaneSyncMode;
  setSyncMode(paneId: string, mode: PaneSyncMode): void;
  /** Every pane's chosen mode; a pane missing here follows. */
  readonly paneModes: Readonly<Record<string, PaneSyncMode>>;
  /** Replace every pane's mode at once, as opening a saved view does. */
  applySyncModes(modes: Readonly<Record<string, PaneSyncMode>>): void;
  publishSelection(
    paneId: string,
    selection: ArtifactLineageSelection | null,
  ): void;
  incomingFor(
    paneId: string,
    artifactId: string | null,
  ): ArtifactLineageIncoming | null;
  mergeInteraction(
    paneId: string,
    artifactId: string | null,
    manual?: ArtifactViewerInteractionContext,
  ): ArtifactViewerInteractionContext | undefined;
  /** The pane whose selection drives the others, while one does. */
  readonly activeSourcePaneId: string | null;
  readonly activeSelection: ArtifactLineageSelection | null;
  /** The last resolve's answer for each listening artifact. */
  readonly resolvedByArtifactId: Readonly<
    Record<string, ArtifactLineageIncoming>
  >;
  /** Drops the driving selection, as the publisher clearing it would. */
  clearSelection(): void;
}

function ignore(): void {}

function sameIncoming(
  left: ArtifactLineageIncoming | null,
  right: ArtifactLineageIncoming | null,
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.syncMode === right.syncMode &&
    left.sourcePaneId === right.sourcePaneId &&
    left.selectionRevision === right.selectionRevision &&
    left.pageMatches?.length === right.pageMatches?.length &&
    (left.pageMatches?.every((match, i) => match === right.pageMatches?.[i]) ??
      true) &&
    left.status === right.status &&
    left.relationship === right.relationship &&
    left.rowIndices === right.rowIndices &&
    left.featureMatches === right.featureMatches &&
    left.regionIndices === right.regionIndices &&
    (left.hops ?? null) === (right.hops ?? null)
  );
}

interface MergedEntry {
  readonly manual: ArtifactViewerInteractionContext | undefined;
  readonly artifactId: string;
  readonly incoming: ArtifactLineageIncoming | null;
  readonly selection: ArtifactKeySelection;
  readonly merged: ArtifactViewerInteractionContext;
}

/**
 * Brushing and linking across Stage panes through backend record lineage
 * (ADR 0031). It holds the session's sync modes, resolves the publishing
 * pane's selection onto the listening panes' artifacts, and hands each pane an
 * interaction context that keeps any manual selection link it already had.
 */
export function useStageLineageLinks({
  workspaceId,
  openPanes,
  graphArtifactIds,
}: UseStageLineageLinksOptions): StageLineageLinks {
  const [state, dispatch] = React.useReducer(
    reduceStageLineage,
    INITIAL_STAGE_LINEAGE_STATE,
  );

  // Each pane keeps one callback and one context object for as long as what
  // it shows is unchanged: a viewer reacts to a new context by publishing its
  // fields and activity again, which would loop through the Workbench.
  const lineageCallbacks = React.useRef(
    new Map<string, (selection: ArtifactLineageSelection | null) => void>(),
  );
  const merged = React.useRef(new Map<string, MergedEntry>());

  const openPaneKey = openPanes.map((pane) => pane.paneId).join("\u0000");
  React.useEffect(() => {
    const openPaneIds = openPaneKey ? openPaneKey.split("\u0000") : [];
    const open = new Set(openPaneIds);
    for (const cache of [lineageCallbacks.current, merged.current]) {
      for (const paneId of cache.keys()) {
        if (!open.has(paneId)) cache.delete(paneId);
      }
    }
    dispatch({ type: "prune_panes", openPaneIds });
  }, [openPaneKey]);

  // What each pane drew last time, so a pane that moves to another artifact
  // drops the pin and the selection it held on the old one.
  const paneArtifacts = React.useRef(new Map<string, string>());
  React.useEffect(() => {
    const seen = paneArtifacts.current;
    const next = new Map<string, string>();
    for (const { paneId, artifactId, sequenceArtifactIds } of openPanes) {
      const current = JSON.stringify(sequenceArtifactIds ?? artifactId);
      next.set(paneId, current);
      if (seen.has(paneId) && seen.get(paneId) !== current) {
        dispatch({ type: "pane_artifact_changed", paneId });
      }
    }
    paneArtifacts.current = next;
  }, [openPanes]);

  const targetKey = lineageTargetArtifactIds(state, openPanes).join("\u0000");
  const graphIds = React.useMemo(
    () => [...new Set(graphArtifactIds)].slice(0, MAX_GRAPH_ARTIFACT_IDS),
    [graphArtifactIds],
  );
  const graphKey = graphIds.join("\u0000");
  const graphIdsRef = React.useRef(graphIds);
  React.useEffect(() => {
    graphIdsRef.current = graphIds;
  }, [graphIds]);

  const { activeSelection, activeSourcePaneId, requestSeq } = state;
  React.useEffect(() => {
    if (!activeSelection || !activeSourcePaneId || !targetKey) return;
    const targetIds = targetKey.split("\u0000");
    const controller = new AbortController();
    const items = activeSelection.items.map((item) => ({
      kind: item.kind,
      ...(item.index !== undefined ? { index: item.index } : {}),
      ...(item.id !== undefined ? { id: item.id } : {}),
    }));
    const batches = [];
    for (
      let start = 0;
      start < targetIds.length;
      start += MAX_TARGET_ARTIFACT_IDS
    ) {
      const targets = targetIds.slice(start, start + MAX_TARGET_ARTIFACT_IDS);
      const graph = new Set([
        activeSelection.artifactId,
        ...targets,
        ...graphIdsRef.current,
      ]);
      batches.push(
        resolveArtifactLineage(
          workspaceId,
          {
            source_artifact_id: activeSelection.artifactId,
            items,
            target_artifact_ids: targets,
            graph_artifact_ids: [...graph].slice(0, MAX_GRAPH_ARTIFACT_IDS),
            max_hops: LINEAGE_MAX_HOPS,
          },
          controller.signal,
        ),
      );
    }
    // Publish a single snapshot. A failed batch clears only its own old
    // answers, leaving successful siblings available for this selection.
    void Promise.allSettled(batches).then((results) => {
      if (controller.signal.aborted) return;
      const resolvedByArtifactId: Record<string, ArtifactLineageIncoming> = {};
      for (const result of results) {
        if (result.status === "rejected") continue;
        for (const [artifactId, target] of Object.entries(
          result.value.targets,
        )) {
          resolvedByArtifactId[artifactId] = convertResolvedTarget(
            activeSourcePaneId,
            target,
            requestSeq,
          );
        }
      }
      dispatch({
        type: "resolution_received",
        requestSeq,
        resolvedByArtifactId,
      });
    });
    return () => controller.abort();
  }, [
    activeSelection,
    activeSourcePaneId,
    graphKey,
    requestSeq,
    targetKey,
    workspaceId,
  ]);

  const stateRef = React.useRef(state);
  React.useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const publishSelection = React.useCallback(
    (paneId: string, selection: ArtifactLineageSelection | null) => {
      dispatch({ type: "publish_selection", paneId, selection });
    },
    [],
  );

  const clearSelection = React.useCallback(() => {
    const paneId = stateRef.current.activeSourcePaneId;
    if (paneId === null) return;
    dispatch({ type: "publish_selection", paneId, selection: null });
  }, []);

  const openPanesRef = React.useRef(openPanes);
  React.useEffect(() => {
    openPanesRef.current = openPanes;
  }, [openPanes]);

  const setSyncMode = React.useCallback(
    (paneId: string, mode: PaneSyncMode) => {
      const current = stateRef.current;
      const pane = openPanesRef.current.find((pane) => pane.paneId === paneId);
      const artifactId = pane?.artifactId ?? null;
      // Pinning holds what the pane shows now: its pin if it had one, or the
      // live answer for its artifact.
      const snapshotIncoming =
        mode === "pinned"
          ? (incomingLineageForPane(
              current,
              paneId,
              artifactId,
              pane?.sequenceArtifactIds,
            ) ??
            resolvedLineageForPane(
              current,
              paneId,
              artifactId,
              pane?.sequenceArtifactIds,
            ))
          : null;
      dispatch({ type: "set_sync_mode", paneId, mode, snapshotIncoming });
    },
    [],
  );

  const applySyncModes = React.useCallback(
    (modes: Readonly<Record<string, PaneSyncMode>>) => {
      dispatch({ type: "apply_sync_modes", modes });
    },
    [],
  );

  const sourceSelection = React.useMemo<ArtifactKeySelection>(() => {
    if (!activeSelection) return EMPTY_ARTIFACT_KEY_SELECTION;
    const items = activeSelection.items.flatMap((item) =>
      typeof item.index === "number"
        ? [{ values: {}, sourceIndex: item.index }]
        : [],
    );
    return items.length
      ? { kind: "key-selection", items }
      : EMPTY_ARTIFACT_KEY_SELECTION;
  }, [activeSelection]);

  return React.useMemo<StageLineageLinks>(() => {
    const incomingFor = (paneId: string, artifactId: string | null) => {
      const pane = openPanes.find((pane) => pane.paneId === paneId);
      const next = incomingLineageForPane(
        state,
        paneId,
        artifactId,
        pane?.artifactId === artifactId ? pane.sequenceArtifactIds : undefined,
      );
      const previous = merged.current.get(paneId);
      // The selector spreads a new object each call; hand back the one the
      // pane already holds when nothing in it changed.
      if (previous && sameIncoming(previous.incoming, next)) {
        return previous.incoming;
      }
      return next;
    };
    return {
      syncModeFor: (paneId) => syncModeForPane(state, paneId),
      setSyncMode,
      paneModes: state.syncModes,
      applySyncModes,
      publishSelection,
      incomingFor,
      activeSourcePaneId,
      activeSelection,
      resolvedByArtifactId: state.resolvedByArtifactId,
      clearSelection,
      mergeInteraction(paneId, artifactId, manual) {
        if (artifactId === null) return manual;
        let onLineageSelectionChange = lineageCallbacks.current.get(paneId);
        if (!onLineageSelectionChange) {
          onLineageSelectionChange = (selection) =>
            publishSelection(paneId, selection);
          lineageCallbacks.current.set(paneId, onLineageSelectionChange);
        }
        const incoming = incomingFor(paneId, artifactId);
        // Without a manual link, the publisher still shows its own row as
        // selected; every other pane shows none.
        const selection =
          paneId === activeSourcePaneId &&
          activeSelection?.artifactId === artifactId
            ? sourceSelection
            : EMPTY_ARTIFACT_KEY_SELECTION;
        const previous = merged.current.get(paneId);
        if (
          previous &&
          previous.manual === manual &&
          previous.artifactId === artifactId &&
          previous.incoming === incoming &&
          (manual !== undefined || previous.selection === selection)
        ) {
          return previous.merged;
        }
        const context: ArtifactViewerInteractionContext = manual
          ? { ...manual, lineageIncoming: incoming, onLineageSelectionChange }
          : {
              outgoingFields: [],
              selection,
              incoming: [],
              onFieldsChange: ignore,
              onSelectionChange: ignore,
              onActivityChange: ignore,
              lineageIncoming: incoming,
              onLineageSelectionChange,
            };
        merged.current.set(paneId, {
          manual,
          artifactId,
          incoming,
          selection,
          merged: context,
        });
        return context;
      },
    };
  }, [
    activeSelection,
    activeSourcePaneId,
    applySyncModes,
    clearSelection,
    openPanes,
    publishSelection,
    setSyncMode,
    sourceSelection,
    state,
  ]);
}
