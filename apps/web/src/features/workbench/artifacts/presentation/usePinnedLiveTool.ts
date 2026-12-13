/**
 * The one React adapter for `pinnedLiveToolReducer`: it feeds the reducer the
 * pinned tool and the record in hand, and runs the effects it declares.
 *
 * `invoke` calls the matched node or Graph and reads its places.
 * `cancel` aborts that request's controller. Everything about which answer
 * still counts stays in the reducer.
 */
"use client";

import * as React from "react";

import {
  formatPinnedToolStatusLine,
  initialPinnedLiveToolState,
  pinnedLiveToolReducer,
  type PinnedLiveToolAction,
  type PinnedLiveToolEffect,
  type PinnedLiveToolState,
  type PinnedToolRecord,
} from "./pinned-live-tool-reducer";
import {
  EMPTY_PLACE_CANDIDATES,
  numberPlaceCandidateRows,
  type PlaceCandidateRow,
  type PlaceTableColumn,
  type ResolvedTablePlaceColumns,
  type TablePlaceColumnOverrides,
} from "./place-candidates-model";
import { readPlaceCandidatesArtifact } from "./read-place-candidates";
import {
  liveToolTitle,
  matchingProjectToolsForSelection,
  toolKey,
} from "./selection-tools";
import type { PaneLiveToolGraph } from "./types";
import {
  abortLike,
  callMatchedTool,
  failureCode,
  failureMessage,
} from "./useLiveNodeTool";

export interface UsePinnedLiveToolInput {
  readonly workspaceId: string;
  /** The open Graph; `null` where none is open, and nothing is called then. */
  readonly graph: PaneLiveToolGraph | null;
  /** The node pinned to the pane, or `null` when no pane pins one. */
  readonly toolNodeId: string | null;
  readonly targetGraphId?: string | null;
  readonly outputPort?: string | null;
  readonly paused?: boolean;
  /**
   * The person asked this pane to follow records in this session (Enable with
   * Follow, or Follow / Resume). Only then may a tool that can reach a network
   * service search on its own (ADR 0032). Session state: a saved View never
   * carries it, so opening one never starts outside calls by itself.
   */
  readonly autoFollowApproved?: boolean;
  readonly sourceArtifactId?: string | null;
  readonly queryColumns?: readonly (string | null | undefined)[];
  /** Which result columns are the id, the label and the point. */
  readonly outputColumnOverrides?: TablePlaceColumnOverrides;
  /** The record in hand, or `null` when the review has none. */
  readonly record: PinnedToolRecord | null;
}

export interface UsePinnedLiveToolResult {
  readonly state: PinnedLiveToolState;
  /** The phase in one sentence naming the tool and the record; `""` when idle. */
  readonly statusLine: string;
  /** The current answer's rows, numbered as their pins are. */
  readonly rows: readonly PlaceCandidateRow[];
  /** Who answered, for example `GeoNames`; `""` before an answer. */
  readonly sourceLabel: string;
  /** The result table's columns; absent before an answer and for the older type. */
  readonly columns?: readonly PlaceTableColumn[];
  /** The columns read as each role. */
  readonly detectedColumns?: ResolvedTablePlaceColumns;
  readonly retry: () => void;
  readonly searchNow: () => void;
  readonly manual: boolean;
  readonly credentialStatus: "ready" | "missing" | "unknown";
  readonly hoverCandidate: (candidateId: string | null) => void;
}

const NO_ROWS: readonly PlaceCandidateRow[] = [];

export function reducePinnedLiveToolBatch(
  state: PinnedLiveToolState,
  actions: readonly PinnedLiveToolAction[],
): {
  readonly state: PinnedLiveToolState;
  readonly effects: readonly PinnedLiveToolEffect[];
} {
  const effects: PinnedLiveToolEffect[] = [];
  let next = state;
  for (const action of actions) {
    next = pinnedLiveToolReducer(next, action, (effect) => {
      effects.push(effect);
    });
  }
  const startedHere = new Set<number>();
  for (const effect of effects) {
    if (effect.kind === "invoke") startedHere.add(effect.requestId);
  }
  const cancelledHere = new Set<number>();
  for (const effect of effects) {
    if (effect.kind === "cancel" && startedHere.has(effect.requestId)) {
      cancelledHere.add(effect.requestId);
    }
  }
  const owed = effects.filter((effect) => !cancelledHere.has(effect.requestId));
  return { state: next, effects: owed };
}

export function usePinnedLiveTool({
  workspaceId,
  graph,
  toolNodeId,
  targetGraphId,
  outputPort,
  paused = false,
  autoFollowApproved = false,
  sourceArtifactId,
  queryColumns,
  outputColumnOverrides,
  record,
}: UsePinnedLiveToolInput): UsePinnedLiveToolResult {
  const [state, setState] = React.useState<PinnedLiveToolState>(() =>
    initialPinnedLiveToolState(null),
  );
  const stateRef = React.useRef(state);
  const controllersRef = React.useRef(new Map<number, AbortController>());
  const target = React.useMemo(
    () => ({ graphId: targetGraphId, nodeId: toolNodeId }),
    [targetGraphId, toolNodeId],
  );
  const key =
    targetGraphId || toolNodeId
      ? toolKey(targetGraphId ?? graph?.graphId ?? "", toolNodeId)
      : null;
  const tool = React.useMemo(
    () =>
      graph?.registry && record && key
        ? matchingProjectToolsForSelection(
            record.selection,
            graph,
            graph.projectGraphs,
            graph.registry,
            target,
          )[0]
        : undefined,
    [graph, record, key, target],
  );
  // A tool the catalog cannot prove local waits for a person, unless they
  // approved following in this session. A missing credential still waits:
  // the call could only fail.
  const approved = autoFollowApproved && tool?.credentialStatus !== "missing";
  const manual = paused || (tool?.automatic === false && !approved);
  const context = {
    workspaceId,
    graph,
    tool,
    outputPort,
    outputColumnOverrides,
  };
  const contextRef = React.useRef(context);
  React.useLayoutEffect(() => {
    contextRef.current = context;
  });

  const dispatchRef = React.useRef<
    (actions: readonly PinnedLiveToolAction[]) => void
  >(() => undefined);

  const runEffect = React.useCallback((effect: PinnedLiveToolEffect) => {
    const controllers = controllersRef.current;
    if (effect.kind === "cancel") {
      controllers.get(effect.requestId)?.abort();
      controllers.delete(effect.requestId);
      return;
    }
    const {
      workspaceId: workspace,
      graph: openGraph,
      tool,
      outputPort,
      outputColumnOverrides,
    } = contextRef.current;
    const fail = (message: string, errorCode: string | null = null) => {
      dispatchRef.current([
        {
          type: "failed",
          requestId: effect.requestId,
          recordKey: effect.recordKey,
          message,
          errorCode,
        },
      ]);
    };
    if (
      !openGraph ||
      !openGraph.projectId ||
      !openGraph.graphId ||
      !openGraph.registry
    ) {
      fail("Open the Graph that holds this tool to run it.");
      return;
    }
    if (!openGraph.canStartRun) {
      fail("You cannot run this tool here.");
      return;
    }
    if (!tool) {
      fail("This tool cannot run on this record.");
      return;
    }
    const controller = new AbortController();
    controllers.set(effect.requestId, controller);
    const { projectId, graphId } = openGraph;
    void (async () => {
      try {
        const result = await callMatchedTool({
          workspaceId: workspace,
          projectId,
          graphId,
          tool: outputPort
            ? {
                ...tool,
                binding: { ...tool.binding, primaryOutputPort: outputPort },
              }
            : tool,
          signal: controller.signal,
        });
        const ref = result.primaryRef;
        const query =
          effect.selection.kind === "geo-query" ? effect.selection : null;
        const candidates = ref
          ? await readPlaceCandidatesArtifact(
              workspace,
              ref,
              {
                sourceFallback: tool.title,
                query: query?.name,
                near: query?.near,
                overrides: outputColumnOverrides,
              },
              controller.signal,
            )
          : EMPTY_PLACE_CANDIDATES;
        if (controller.signal.aborted) return;
        controllers.delete(effect.requestId);
        dispatchRef.current([
          {
            type: "succeeded",
            requestId: effect.requestId,
            recordKey: effect.recordKey,
            candidates,
            artifactRef: ref,
          },
        ]);
      } catch (failure: unknown) {
        if (controller.signal.aborted || abortLike(failure)) return;
        controllers.delete(effect.requestId);
        fail(failureMessage(failure), failureCode(failure));
      }
    })();
  }, []);

  const dispatch = React.useCallback(
    (actions: readonly PinnedLiveToolAction[]) => {
      const { state: next, effects } = reducePinnedLiveToolBatch(
        stateRef.current,
        actions,
      );
      if (next !== stateRef.current) {
        stateRef.current = next;
        setState(next);
      }
      for (const effect of effects) runEffect(effect);
    },
    [runEffect],
  );
  React.useLayoutEffect(() => {
    dispatchRef.current = dispatch;
  }, [dispatch]);

  const toolTitle =
    tool?.title ?? (graph ? liveToolTitle(graph, target) : "Live tool");
  const recordKey = record?.key ?? null;
  const recordLabel = record?.label ?? "";
  const recordSignature = JSON.stringify([
    workspaceId,
    graph?.projectId,
    graph?.graphId,
    key,
    tool?.configRevision,
    graph?.secretStatusesRevision,
    graph?.canStartRun,
    sourceArtifactId,
    queryColumns,
    outputPort,
    outputColumnOverrides?.idColumn,
    outputColumnOverrides?.labelColumn,
    outputColumnOverrides?.lonColumn,
    outputColumnOverrides?.latColumn,
    record?.signature,
  ]);
  // The selection object is rebuilt on every render; its signature is its
  // identity, so the latest one is read through a ref.
  const recordRef = React.useRef(record);
  React.useLayoutEffect(() => {
    recordRef.current = record;
  }, [record]);

  React.useLayoutEffect(() => {
    const current = recordRef.current;
    const pin: PinnedLiveToolAction = key
      ? { type: "pin_tool", toolNodeId: key, toolTitle }
      : { type: "unpin_tool" };
    const follow: PinnedLiveToolAction = current
      ? {
          type: "record_changed",
          recordKey: current.key,
          recordLabel: current.label,
          selection: current.selection,
          selectionSignature: recordSignature,
        }
      : { type: "record_cleared" };
    dispatch([{ type: "set_paused", paused: manual }, pin, follow]);
  }, [
    dispatch,
    recordKey,
    recordLabel,
    recordSignature,
    key,
    manual,
    toolTitle,
  ]);

  // Unmounting ends whatever is still in flight; its answer belongs to nobody.
  // The state starts over too, so a remount (Strict Mode replays effects)
  // asks again instead of waiting on a call this cleanup aborted.
  React.useLayoutEffect(() => {
    const controllers = controllersRef.current;
    return () => {
      for (const controller of controllers.values()) controller.abort();
      controllers.clear();
      stateRef.current = initialPinnedLiveToolState(null);
    };
  }, []);

  const retry = React.useCallback(() => {
    dispatch([{ type: "retry" }]);
  }, [dispatch]);
  const hoverCandidate = React.useCallback(
    (candidateId: string | null) => {
      dispatch([{ type: "hover_candidate", candidateId }]);
    },
    [dispatch],
  );

  const phase = state.phase;
  const rows = React.useMemo(
    () =>
      phase.kind === "ready"
        ? numberPlaceCandidateRows(phase.candidates.rows)
        : NO_ROWS,
    [phase],
  );
  const sourceLabel = phase.kind === "ready" ? phase.candidates.source : "";
  const columns = phase.kind === "ready" ? phase.candidates.columns : undefined;
  const detectedColumns =
    phase.kind === "ready" ? phase.candidates.detectedColumns : undefined;

  const credentialStatus = tool?.credentialStatus ?? "unknown";
  return React.useMemo(
    () => ({
      state,
      statusLine: formatPinnedToolStatusLine(state),
      rows,
      sourceLabel,
      columns,
      detectedColumns,
      retry,
      searchNow: retry,
      manual,
      credentialStatus,
      hoverCandidate,
    }),
    [
      state,
      rows,
      sourceLabel,
      columns,
      detectedColumns,
      retry,
      manual,
      credentialStatus,
      hoverCandidate,
    ],
  );
}
