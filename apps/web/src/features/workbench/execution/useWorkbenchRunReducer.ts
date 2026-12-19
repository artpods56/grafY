"use client";

import * as React from "react";

import { type ActiveRunSummary } from "@/lib/api";
import { cancelRun } from "@/lib/api/runs";
import { useEffectReducer } from "@/lib/state/use-effect-reducer";

import { instanceKeyText, type RoomInstanceState } from "../collaboration";
import { isServiceProviderNode } from "../authoring/types";
import { selectedNodeAndAncestorIds, type RunScope } from "./execution-plan";
import { useRunExecution } from "./useRunExecution";
import {
  initialWorkbenchRunState,
  workbenchRunReducer,
} from "./workbench-run-reducer";

type RunExecutionOptions = Parameters<typeof useRunExecution>[0];
type StartRunWorkflow = ReturnType<typeof useRunExecution>["runWorkflow"];

type UseWorkbenchRunReducerOptions = Omit<
  RunExecutionOptions,
  "setRunError" | "roomActiveRuns"
> &
  Required<
    Pick<
      RunExecutionOptions,
      "roomConnected" | "roomRunsRevision" | "roomInstancesRevision"
    >
  > & {
    readonly openGraphId: string | null;
    readonly callTrail: readonly { readonly nodeId: string }[];
    readonly roomActiveRuns: readonly ActiveRunSummary[];
    readonly roomInstances: ReadonlyMap<string, RoomInstanceState>;
    readonly authoringError: string | null;
    readonly onClearAuthoringError: () => void;
    readonly onDismissAuthoringError: (message: string) => void;
    /**
     * Told in the same layout pass that records a Run starting or ending, so
     * a caller that has to know before this hook runs (the authoring gate)
     * re-renders together with it instead of copying the flag during render.
     */
    readonly onRunningChange?: (running: boolean) => void;
  };

export function useWorkbenchRunReducer({
  openGraphId,
  callTrail,
  roomInstances,
  authoringError,
  onClearAuthoringError,
  onDismissAuthoringError,
  onRunningChange,
  ...executionOptions
}: UseWorkbenchRunReducerOptions) {
  const { workspaceId, projectId, nodes, roomActiveRuns } = executionOptions;
  const startRunWorkflowRef = React.useRef<StartRunWorkflow | null>(null);
  const projectLifetimeRef = React.useRef<symbol | null>(null);
  const errorRef = React.useRef<string | null>(null);
  const runningRef = React.useRef(false);

  const [state, dispatch] = useEffectReducer(
    workbenchRunReducer,
    initialWorkbenchRunState,
    (effect, dispatch) => {
      switch (effect.kind) {
        case "clearAuthoringError":
          onClearAuthoringError();
          break;
        case "clearAuthoringErrorIfMatches":
          if (authoringError === effect.message) {
            onDismissAuthoringError(effect.message);
          }
          break;
        case "startRunWorkflow":
          void startRunWorkflowRef.current?.(
            effect.scope,
            effect.explicitNodeIds,
          );
          break;
        case "cancelGraphRun": {
          const lifetime = projectLifetimeRef.current;
          if (lifetime === null || effect.projectId !== projectId) break;

          const { runId } = effect;
          void cancelRun(workspaceId, effect.projectId, runId).then(
            () => {
              if (projectLifetimeRef.current === lifetime) {
                dispatch({ kind: "cancelRunSucceeded", runId });
              }
            },
            (error: unknown) => {
              if (projectLifetimeRef.current === lifetime) {
                dispatch({
                  kind: "cancelRunFailed",
                  runId,
                  message:
                    error instanceof Error
                      ? error.message
                      : "The Run could not be cancelled.",
                });
              }
            },
          );
          break;
        }
      }
    },
  );

  React.useLayoutEffect(() => {
    projectLifetimeRef.current = Symbol();
    dispatch({ kind: "resetForProject", projectId });
    return () => {
      projectLifetimeRef.current = null;
    };
  }, [dispatch, projectId, workspaceId]);

  React.useLayoutEffect(() => {
    errorRef.current = state.error;
  }, [state]);

  const setRunError = React.useCallback<
    React.Dispatch<React.SetStateAction<string | null>>
  >(
    (value) => {
      const message =
        typeof value === "function" ? value(errorRef.current) : value;
      errorRef.current = message;
      dispatch({ kind: "setError", message, nodeId: null });
    },
    [dispatch],
  );
  const setExecutionError = React.useCallback(
    (message: string | null, nodeId?: string | null) => {
      errorRef.current = message;
      dispatch({ kind: "setError", message, nodeId: nodeId ?? null });
    },
    [dispatch],
  );

  const {
    running,
    runningScope,
    announcement,
    runWorkflow: startRunWorkflow,
    cancelCurrentRun,
    ownRunStatus,
    ownRun,
    activeRuns,
    instanceStates,
    resultByNodeId,
    refresh,
    outcome,
    clearOutcome,
    stopping,
  } = useRunExecution({ ...executionOptions, setRunError: setExecutionError });

  React.useLayoutEffect(() => {
    startRunWorkflowRef.current = startRunWorkflow;
  }, [startRunWorkflow]);

  const onRunningChangeRef = React.useRef(onRunningChange);
  React.useLayoutEffect(() => {
    onRunningChangeRef.current = onRunningChange;
  }, [onRunningChange]);
  React.useLayoutEffect(() => {
    runningRef.current = running;
    dispatch({ kind: "syncExecution", running, runningScope, announcement });
    onRunningChangeRef.current?.(running);
  }, [announcement, dispatch, running, runningScope]);

  const isExecutionRunning = React.useCallback(() => runningRef.current, []);
  const clearRunError = React.useCallback(
    () => dispatch({ kind: "clearError" }),
    [dispatch],
  );
  const dismissRunError = React.useCallback(
    (message: string) => dispatch({ kind: "dismissError", message }),
    [dispatch],
  );
  /**
   * S (§7.1 Progress): the out-of-date steps in the targets' upstream
   * closure, taken when a Run is asked for. Progress and the outcome notice
   * count against it.
   */
  const [progressSnapshot, setProgressSnapshot] = React.useState<
    readonly string[]
  >([]);
  const snapshotInputsRef = React.useRef({
    nodes,
    edges: executionOptions.edges,
    states: {} as Record<string, RoomInstanceState>,
  });
  const runWorkflow = React.useCallback(
    (scope: RunScope, explicitNodeIds?: readonly string[]) => {
      if (!runningRef.current) {
        const { nodes: current, edges, states } = snapshotInputsRef.current;
        const closure =
          scope === "all"
            ? new Set(current.map((node) => node.id))
            : selectedNodeAndAncestorIds(
                current,
                edges,
                explicitNodeIds ? new Set(explicitNodeIds) : undefined,
              );
        setProgressSnapshot(
          current
            .filter(
              (node) =>
                closure.has(node.id) &&
                !isServiceProviderNode(node.data.spec) &&
                (states[node.id]?.state === "stale" ||
                  states[node.id]?.state === "failed"),
            )
            .map((node) => node.id),
        );
        clearOutcome();
      }
      dispatch({ kind: "requestRun", scope, explicitNodeIds });
    },
    [clearOutcome, dispatch],
  );
  const cancelGraphRun = React.useCallback(
    (runId: string) => dispatch({ kind: "requestCancelRun", runId, projectId }),
    [dispatch, projectId],
  );

  const openGraphRuns = React.useMemo(
    () =>
      openGraphId
        ? roomActiveRuns.filter((run) => run.graph_id === openGraphId)
        : [],
    [openGraphId, roomActiveRuns],
  );
  const nodeInstanceStates = React.useMemo(() => {
    const states: Record<string, RoomInstanceState> = {};
    if (openGraphId === null || projectId === null) return states;
    const callPath = callTrail.map((entry) => entry.nodeId);
    for (const node of nodes) {
      const instance = roomInstances.get(
        instanceKeyText({
          project_id: projectId,
          graph_id: openGraphId,
          call_path: callPath,
          node_id: node.id,
          map_index: null,
        }),
      );
      if (instance) states[node.id] = instance;
    }
    return states;
  }, [callTrail, nodes, openGraphId, projectId, roomInstances]);

  React.useLayoutEffect(() => {
    snapshotInputsRef.current = {
      nodes,
      edges: executionOptions.edges,
      states: nodeInstanceStates,
    };
  });

  const cancellingRunIds = React.useMemo(
    () => new Set(state.cancellingRunIds),
    [state.cancellingRunIds],
  );
  return {
    state,
    dispatch,
    transientRunError: state.error,
    runError: authoringError ?? state.error,
    runErrorNodeId: authoringError ? null : state.errorNodeId,
    setRunError,
    clearRunError,
    dismissRunError,
    running: state.running,
    runningScope: state.runningScope,
    isExecutionRunning,
    announcement: state.announcement,
    runWorkflow,
    cancellingRunIds,
    cancelGraphRun,
    openGraphRuns,
    nodeInstanceStates,
    ownRunStatus,
    activeRuns,
    instanceStates,
    resultByNodeId,
    refresh,
    /** This tab's own Run, while active. */
    ownRun,
    /** Stop this tab's own Run (⌘., the Run button, the run strip). */
    cancelCurrentRun,
    stopping,
    /** S: the steps this tab's Run (or last Run) set out to bring up to date. */
    progressSnapshot,
    /** How this tab's last Run ended, until dismissed. */
    outcome,
    clearOutcome,
  };
}
