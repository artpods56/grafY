/**
 * The one React adapter for `pinnedLiveToolReducer`: it feeds the reducer the
 * pinned tool and the record in hand, and runs the effects it declares.
 *
 * `invoke` finds the pinned node among the tools the record's selection
 * matches (`matchingGraphNodesForSelection`, so a place lookup gets the name
 * on its `scalar.text` input and the pin on its `geo.point` input), calls it
 * through `callMatchedTool`, and reads the `geo.place_candidates@1` answer.
 * `cancel` aborts that request's controller. Everything about which answer
 * still counts stays in the reducer.
 */
"use client";

import * as React from "react";

import { fetchArtifactJsonPayload } from "@/lib/api";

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
  parsePlaceCandidates,
  type PlaceCandidateRow,
} from "./place-candidates-model";
import { matchingGraphNodesForSelection } from "./selection-tools";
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
  readonly retry: () => void;
  readonly hoverCandidate: (candidateId: string | null) => void;
}

const NO_ROWS: readonly PlaceCandidateRow[] = [];

/** The pinned node's title as the graph names it, for every status line. */
function toolTitleOf(
  graph: PaneLiveToolGraph | null,
  toolNodeId: string | null,
): string {
  if (!graph || !toolNodeId) return "";
  const node = graph.nodes.find((item) => item.id === toolNodeId);
  return node?.data.spec.title.trim() ?? "";
}

/**
 * Runs `actions` through the reducer in order and hands back the effects
 * still owed afterwards. A call started and cancelled within the same batch —
 * a new tool and a new record arriving together — is never sent.
 */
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
  record,
}: UsePinnedLiveToolInput): UsePinnedLiveToolResult {
  const [state, setState] = React.useState<PinnedLiveToolState>(() =>
    initialPinnedLiveToolState(null),
  );
  const stateRef = React.useRef(state);
  const controllersRef = React.useRef(new Map<number, AbortController>());
  const contextRef = React.useRef({ workspaceId, graph });
  React.useEffect(() => {
    contextRef.current = { workspaceId, graph };
  }, [graph, workspaceId]);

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
    const { workspaceId: workspace, graph: openGraph } = contextRef.current;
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
    const tool = matchingGraphNodesForSelection(
      effect.selection,
      openGraph.nodes,
      openGraph.edges,
      openGraph.registry,
    ).find((match) => match.nodeId === effect.toolNodeId);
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
          tool,
          signal: controller.signal,
        });
        const ref = result.primaryRef;
        const payload = ref
          ? await fetchArtifactJsonPayload(
              workspace,
              ref.artifact_id,
              controller.signal,
            )
          : null;
        if (controller.signal.aborted) return;
        controllers.delete(effect.requestId);
        dispatchRef.current([
          {
            type: "succeeded",
            requestId: effect.requestId,
            recordKey: effect.recordKey,
            candidates: payload
              ? parsePlaceCandidates(payload)
              : EMPTY_PLACE_CANDIDATES,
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
  React.useEffect(() => {
    dispatchRef.current = dispatch;
  }, [dispatch]);

  const toolTitle = toolTitleOf(graph, toolNodeId);
  const recordKey = record?.key ?? null;
  const recordLabel = record?.label ?? "";
  const recordSignature = record?.signature ?? "";
  // The selection object is rebuilt on every render; its signature is its
  // identity, so the latest one is read through a ref.
  const recordRef = React.useRef(record);
  React.useEffect(() => {
    recordRef.current = record;
  }, [record]);

  React.useEffect(() => {
    const current = recordRef.current;
    const pin: PinnedLiveToolAction = toolNodeId
      ? { type: "pin_tool", toolNodeId, toolTitle }
      : { type: "unpin_tool" };
    const follow: PinnedLiveToolAction = current
      ? {
          type: "record_changed",
          recordKey: current.key,
          recordLabel: current.label,
          selection: current.selection,
          selectionSignature: current.signature,
        }
      : { type: "record_cleared" };
    dispatch([pin, follow]);
  }, [
    dispatch,
    recordKey,
    recordLabel,
    recordSignature,
    toolNodeId,
    toolTitle,
  ]);

  // Unmounting ends whatever is still in flight; its answer belongs to nobody.
  // The state starts over too, so a remount (Strict Mode replays effects)
  // asks again instead of waiting on a call this cleanup aborted.
  React.useEffect(() => {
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

  return {
    state,
    statusLine: formatPinnedToolStatusLine(state),
    rows,
    sourceLabel,
    retry,
    hoverCandidate,
  };
}
