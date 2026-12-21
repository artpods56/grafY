"use client";

import type { WindowSizes } from "./tiff-window-inputs";
import * as React from "react";

import {
  type ActiveRunSummary,
  type InstanceState,
  type Run,
  type RunNodeResult,
  type RunStatus,
  type RunTargetInput,
  type SavedGraphOrigin,
} from "@/lib/api";
import { cancelRun, getRun, listRuns, startRun } from "@/lib/api/runs";
import { ApiError } from "@/lib/api/client";
import {
  nodeSecretBindingReady,
  nodeSecretInputs,
  type WorkflowNodeSecretInput,
} from "../authoring/node-secrets";
import type { WorkflowEdge } from "../authoring/types";
import {
  executionSubgraphFor,
  executionValidationIssue,
  runTargetsFor,
  type RunScope,
  type WorkflowNode,
} from "./execution-plan";
import {
  instanceStateByNodeId,
  loadInstanceSnapshot,
  withInstanceResults,
  withInstanceStates,
  type NodeInstanceState,
} from "./run-execution/state";
import type { NodeSecretStatusesByNode } from "./useNodeSecrets";
import type { ActiveSavedGraph } from "../collaboration/useSavedGraphLifecycle";

/**
 * How often the run surface re-reads the Project when no room is carrying it.
 * A live room push replaces this entirely; the interval is only the fallback.
 */
export const RUN_SURFACE_POLL_INTERVAL_MS = 2_000;

interface UseRunExecutionOptions {
  windowSizes?: WindowSizes;
  workspaceId: string;
  /** A Run is a demand inside a Project, so nothing here is addressed by Graph alone. */
  projectId: string | null;
  registryAvailable: boolean;
  nodes: readonly WorkflowNode[];
  edges: readonly WorkflowEdge[];
  origins?: readonly SavedGraphOrigin[];
  activeGraph: ActiveSavedGraph | null;
  currentExecutionFingerprint: string;
  /** The canvas' topology matches the head it was read from, so a Run may start. */
  canRunSavedGraph: boolean;
  /**
   * Why `canRunSavedGraph` is false. The workbench computes this from the
   * room and the saved graph; a missing reason falls back to a save wait.
   */
  runBlockedReason?: string | null;
  nodeSecretStatuses: NodeSecretStatusesByNode;
  /** True while the Project room is connected: its pushes replace all polling. */
  roomConnected?: boolean;
  /** The room's active Runs, straight from `room.ready` / `run.started` / `run.finished`. */
  roomActiveRuns?: readonly ActiveRunSummary[] | null;
  /** Bumped by the room on `run.started` and `run.finished`. */
  roomRunsRevision?: number;
  /** Bumped by the room on `instances.changed`. */
  roomInstancesRevision?: number;
  setNodes: React.Dispatch<React.SetStateAction<WorkflowNode[]>>;
  setRunError: (message: string | null, nodeId?: string | null) => void;
}

/** How this tab's last Run ended, for the outcome notice (§7.1 Finished). */
export interface OwnRunOutcome {
  readonly quiet?: boolean;
  readonly graphId: string;
  readonly progressSnapshot: readonly string[];
  readonly runId: string;
  readonly status: RunStatus;
  /** The server's message, kept for Technical details only. */
  readonly error: string | null;
  /** The canvas moved while it ran, so "up to date" would not be true. */
  readonly documentMoved: boolean;
  readonly scope: RunScope;
}

/** What this tab asked for, while it asked for it. */
export interface OwnRunState {
  readonly runId: string;
  readonly scope: RunScope;
  readonly graphId: string;
  readonly targets: readonly RunTargetInput[];
  readonly startedFingerprint: string;
  readonly status: RunStatus;
  readonly stopping: boolean;
  readonly progressSnapshot: readonly string[];
  readonly createdAt: string;
}

interface TrackedRun extends OwnRunState {
  readonly quiet?: boolean;
  readonly launchOrder: number;
}

function projectRuns() {
  return {
    own: new Map<string, TrackedRun>(),
    retrySettlement: new Set<string>(),
    launching: new Set<string>(),
    nextLaunch: 0,
    listRequest: 0,
  };
}

const RUN_BLOCKED_WAITING_FOR_SAVE =
  "Waiting for recent edits to finish saving before running.";

/**
 * Why a saved graph cannot start a Run, or null when it can.
 *
 * `canRunSavedGraph` is `activeGraph && canStartRun && projectEditsTrusted && !isDirty`.
 * Unsynced room edits are reported ahead of a plain dirty wait, because those
 * edits will not finish saving on their own.
 */
export function savedGraphRunBlockedReason(input: {
  readonly activeGraph: boolean;
  readonly canStartRun: boolean;
  readonly projectEditsTrusted: boolean;
  readonly hasUnsyncedRoomEdits: boolean;
  readonly isDirty: boolean;
}): string | null {
  if (
    input.activeGraph &&
    input.canStartRun &&
    input.projectEditsTrusted &&
    !input.isDirty
  ) {
    return null;
  }
  if (!input.activeGraph) return "Save the graph before running it.";
  if (!input.canStartRun) {
    return "You do not have permission to run this workflow.";
  }
  if (!input.projectEditsTrusted) {
    return "Connection to the server was lost. Wait for reconnection or reload the page before running.";
  }
  if (input.hasUnsyncedRoomEdits) {
    return "Recent changes failed to save to the server. Reload the page to resync before running.";
  }
  return RUN_BLOCKED_WAITING_FOR_SAVE;
}

function isTerminalRunStatus(status: RunStatus): boolean {
  return (
    status === "succeeded" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "interrupted"
  );
}

function runFailureMessage(run: Run): string {
  if (run.error) return run.error;
  switch (run.status) {
    case "failed":
      return "The Run failed. Its instances show why.";
    case "cancelled":
      return "The Run was cancelled.";
    case "interrupted":
      return "The Run was interrupted before it finished. Running it again resumes from what is already fresh.";
    default:
      return "The Run ended without making its targets fresh.";
  }
}

export function useRunExecution({
  workspaceId,
  projectId,
  registryAvailable,
  nodes,
  edges,
  origins = [],
  windowSizes,
  activeGraph,
  currentExecutionFingerprint,
  canRunSavedGraph,
  runBlockedReason = null,
  nodeSecretStatuses,
  roomConnected = false,
  roomActiveRuns = null,
  roomRunsRevision = 0,
  roomInstancesRevision = 0,
  setNodes,
  setRunError,
}: UseRunExecutionOptions) {
  // POSTs, cancellations and room reads can all finish before React renders.
  // Keep the live collection scoped to the Project and publish immutable rows.
  const runsRef = React.useRef(projectRuns());
  const [ownRuns, setOwnRuns] = React.useState<readonly OwnRunState[]>([]);
  const publishOwnRuns = React.useCallback(() => {
    setOwnRuns(
      [...runsRef.current.own.values()].sort(
        (a, b) => a.launchOrder - b.launchOrder,
      ),
    );
  }, []);
  const generationRef = React.useRef(0);
  const mountedRef = React.useRef(true);
  const snapshotRef = React.useRef({
    activeGraph,
    fingerprint: currentExecutionFingerprint,
  });
  React.useLayoutEffect(() => {
    snapshotRef.current = {
      activeGraph,
      fingerprint: currentExecutionFingerprint,
    };
  }, [activeGraph, currentExecutionFingerprint]);

  const [announcement, setAnnouncement] = React.useState("");
  const [outcomesByGraph, setOutcomesByGraph] = React.useState<
    Readonly<Record<string, OwnRunOutcome>>
  >({});
  const [settlementRetryCount, setSettlementRetryCount] = React.useState(0);
  const syncSettlementRetry = React.useCallback(() => {
    setSettlementRetryCount(runsRef.current.retrySettlement.size);
  }, []);
  const [activeRuns, setActiveRuns] = React.useState<readonly Run[]>([]);
  const [instanceStates, setInstanceStates] = React.useState<
    Readonly<Record<string, NodeInstanceState>>
  >({});
  const [resultByNodeId, setResultByNodeId] = React.useState<
    Readonly<Record<string, RunNodeResult>>
  >({});

  /** Fingerprint each node's stored result was read under. */
  const loadedFingerprintsRef = React.useRef(new Map<string, string>());
  // The published results as a ref, so a refresh that moves one node does not
  // rebuild the map from whatever React happens to have rendered.
  const resultByNodeIdRef = React.useRef<Record<string, RunNodeResult>>({});
  React.useLayoutEffect(() => {
    mountedRef.current = true;
    const runs = projectRuns();
    runsRef.current = runs;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOwnRuns([]);
    setActiveRuns([]);
    setOutcomesByGraph({});
    setSettlementRetryCount(0);
    setAnnouncement("");
    return () => {
      // Leaving a Project never cancels its Runs.
      mountedRef.current = false;
      runs.own.clear();
      runs.retrySettlement.clear();
    };
  }, [projectId, workspaceId]);

  // What this surface is reading: a Graph, inside a Project. Both halves matter,
  // because a Project holds several Graphs and their instances are separate.
  const graphKey =
    projectId && activeGraph
      ? `${projectId}\u0000${activeGraph.graphId}`
      : null;

  const graphId = activeGraph?.graphId;
  const ownRunsOnOpenGraph = React.useMemo(
    () => ownRuns.filter((run) => run.graphId === graphId),
    [graphId, ownRuns],
  );
  const ownRun = ownRunsOnOpenGraph.at(-1) ?? null;
  const stoppingRunIds = React.useMemo<ReadonlySet<string>>(
    () =>
      new Set(ownRuns.filter((run) => run.stopping).map((run) => run.runId)),
    [ownRuns],
  );
  const instanceRequestRef = React.useRef(0);
  const publishInstances = React.useCallback(
    async (options: { onlyNodeIds?: ReadonlySet<string> } = {}) => {
      if (
        !projectId ||
        !graphId ||
        snapshotRef.current.activeGraph?.graphId !== graphId
      )
        return;
      const request = ++instanceRequestRef.current;
      const generation = generationRef.current;
      const stillCurrent = () =>
        mountedRef.current &&
        generation === generationRef.current &&
        snapshotRef.current.activeGraph?.graphId === graphId &&
        request === instanceRequestRef.current;

      const loaded = loadedFingerprintsRef.current;
      // The state list is read first and tells us which results moved, so a room
      // push about an unchanged fingerprint costs nothing extra.
      const snapshot = await loadInstanceSnapshot(
        workspaceId,
        projectId,
        graphId,
        // The fingerprints already held are always offered: a refresh that finds
        // an instance pointing at the result it pointed at last time has nothing
        // new to show, and re-reading it would make the surface's read rate grow
        // with how often it is refreshed.
        {
          onlyNodeIds: options.onlyNodeIds,
          loadedFingerprints: loaded,
        },
      ).catch((error: unknown) => {
        if (stillCurrent()) {
          setRunError(
            error instanceof Error
              ? error.message
              : "Node instance state is unavailable.",
          );
        }
        return null;
      });
      if (!snapshot || !stillCurrent()) return;

      const states: Record<string, NodeInstanceState> = {};
      const fingerprints = new Map(loaded);
      const byNodeId = instanceStateByNodeId(snapshot.instances);
      for (const [nodeId, instance] of byNodeId) {
        states[nodeId] = instance.state;
        if (instance.last_result_fingerprint) {
          fingerprints.set(nodeId, instance.last_result_fingerprint);
        } else {
          fingerprints.delete(nodeId);
        }
      }
      loadedFingerprintsRef.current = fingerprints;

      const results = new Map<string, RunNodeResult>(
        Object.entries(resultByNodeIdRef.current),
      );
      for (const result of snapshot.results) {
        results.set(result.node_id, result);
      }
      const resultsByNodeId = Object.fromEntries(results);
      resultByNodeIdRef.current = resultsByNodeId;

      setInstanceStates(states);
      setResultByNodeId(resultsByNodeId);
      // Overlays and stored results move together, in one publish, so a node
      // cannot be shown as fresh while still carrying the outputs of an older
      // fingerprint.
      setNodes((current) =>
        withInstanceResults(withInstanceStates(current, byNodeId), results),
      );
    },
    [projectId, graphId, setNodes, setRunError, workspaceId],
  );

  const refreshActiveRuns = React.useCallback(async () => {
    if (!projectId) return;
    const runs = runsRef.current;
    const request = ++runs.listRequest;
    try {
      const listed = await listRuns(workspaceId, projectId, {
        activeOnly: true,
      });
      if (
        !mountedRef.current ||
        runs !== runsRef.current ||
        request !== runs.listRequest
      )
        return;
      setActiveRuns(listed.runs);
    } catch {
      // A failed read of the Run list is not worth an error banner: the room, or
      // the next poll, answers again.
    }
  }, [projectId, workspaceId]);

  const finishOwnRun = React.useCallback(
    (runId: string, run: Run) => {
      const runs = runsRef.current;
      const pending = runs.own.get(runId);
      if (!mountedRef.current || !pending || runs !== runsRef.current) return;

      runs.own.delete(runId);
      if (runs.retrySettlement.delete(runId)) syncSettlementRetry();
      publishOwnRuns();
      const snapshot = snapshotRef.current;
      const onOpenGraph = snapshot.activeGraph?.graphId === pending.graphId;
      const documentMoved =
        onOpenGraph && snapshot.fingerprint !== pending.startedFingerprint;
      if (onOpenGraph) void publishInstances();
      setOutcomesByGraph((current) => ({
        ...current,
        [pending.graphId]: {
          runId,
          graphId: pending.graphId,
          progressSnapshot: pending.progressSnapshot,
          status: run.status,
          error: run.error,
          documentMoved,
          scope: pending.scope,
          ...(pending.quiet ? { quiet: true } : {}),
        },
      }));
      if (run.status === "failed" || run.status === "interrupted") {
        // Never let an unrelated edit conceal a real failure or interruption.
        setAnnouncement(runFailureMessage(run));
        return;
      }
      if (documentMoved) {
        if (pending.quiet && run.status === "succeeded") return;
        // The Run finished, but not into the canvas this person is looking at.
        // Saying "fresh" here would be the lie: the document moved under it, so
        // what the cards hold is whatever that move left standing.
        setRunError(
          run.status === "cancelled"
            ? "The Run was cancelled. The graph had already moved, so its nodes show the state that move left them in."
            : "The graph changed while the Run was going. Its results are stored, and the nodes it touched read as stale.",
        );
        setAnnouncement(`Run ${run.status}, and the graph had already moved.`);
        return;
      }
      if (run.status === "succeeded") {
        setAnnouncement("Run made its targets fresh.");
      } else {
        // The shell's outcome notice words a failure (§7.4); this is only what
        // a screen reader hears.
        setAnnouncement(runFailureMessage(run));
      }
    },
    [publishInstances, publishOwnRuns, setRunError, syncSettlementRetry],
  );

  // The room announces changes to the Project. Only an individual read can
  // tell us how a particular demand ended, even after it left the active list.
  const settleOwnRun = React.useCallback(
    async (runId: string) => {
      const runs = runsRef.current;
      const requested = runs.own.get(runId);
      if (!requested || !projectId) return;
      let run: Run;
      try {
        run = await getRun(workspaceId, projectId, runId);
      } catch {
        // Keep retrying even when the room is connected, because the final
        // room event may already have fired for this Run.
        if (runs === runsRef.current && runs.own.has(runId)) {
          if (!runs.retrySettlement.has(runId)) {
            runs.retrySettlement.add(runId);
            syncSettlementRetry();
          }
        }
        return;
      }
      const pending = runs.own.get(runId);
      if (!mountedRef.current || !pending || runs !== runsRef.current) return;
      if (runs.retrySettlement.delete(runId)) syncSettlementRetry();
      if (!isTerminalRunStatus(run.status)) {
        if (pending === requested && pending.status !== run.status) {
          runs.own.set(runId, { ...pending, status: run.status });
          publishOwnRuns();
        }
        return;
      }

      finishOwnRun(runId, run);
    },
    [finishOwnRun, projectId, publishOwnRuns, syncSettlementRetry, workspaceId],
  );

  const settleOwnRuns = React.useCallback(async () => {
    await Promise.all([...runsRef.current.own.keys()].map(settleOwnRun));
  }, [settleOwnRun]);

  const refresh = React.useCallback(async () => {
    await Promise.all([
      publishInstances(),
      refreshActiveRuns(),
      settleOwnRuns(),
    ]);
  }, [publishInstances, refreshActiveRuns, settleOwnRuns]);

  // Opening a Project's Graph reads what its instances already hold, whether or
  // not anyone here has run anything. That is what lets a node show the result
  // its instance stored before this tab asked for anything.
  React.useEffect(() => {
    generationRef.current += 1;
    loadedFingerprintsRef.current = new Map();
    resultByNodeIdRef.current = {};
    // Moving to another Graph, or out of the Project entirely, ends the previous
    // canvas' state before anything is read for the new one. A card that kept
    // another Graph's fresh badge, or another Project's stored result, while the
    // first read was in flight would be a lie about work nobody asked for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setInstanceStates({});
    setResultByNodeId({});
    if (!graphKey) return;
    void publishInstances();
    // `graphKey` is the whole identity of what to read.
  }, [graphKey, publishInstances]);

  // The room's `instances.changed` is an event to wait on, so it replaces both
  // the poll and a guess about which nodes moved.
  React.useEffect(() => {
    if (!roomConnected || roomInstancesRevision === 0 || !graphKey) return;
    void publishInstances();
  }, [graphKey, publishInstances, roomConnected, roomInstancesRevision]);

  // Reconcile on reconnect even if the new room has no revisions yet.
  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refreshActiveRuns();
    void settleOwnRuns();
  }, [refreshActiveRuns, roomConnected, roomRunsRevision, settleOwnRuns]);

  // Without a room the surface falls back to polling, and only while something
  // could still move: this tab's Run, or a Run somebody else has open. A failed
  // settlement read also retries while connected because no further push may come.
  const pollingNeeded =
    (!roomConnected && (ownRuns.length > 0 || activeRuns.length > 0)) ||
    settlementRetryCount > 0;
  React.useEffect(() => {
    if (!pollingNeeded) return;
    const timer = window.setInterval(() => {
      if (!roomConnected) {
        void refresh();
      } else {
        void Promise.all(
          [...runsRef.current.retrySettlement].map(settleOwnRun),
        );
      }
    }, RUN_SURFACE_POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [pollingNeeded, refresh, roomConnected, settleOwnRun]);

  const runWorkflow = React.useCallback(
    async (
      scope: RunScope,
      explicitNodeIds?: readonly string[],
      progressSnapshot: readonly string[] = [],
      quiet = false,
    ) => {
      if (!registryAvailable) return;
      if (!projectId || !activeGraph) {
        setRunError("Save the graph before running it.");
        return;
      }
      if (!canRunSavedGraph) {
        setRunError(runBlockedReason ?? RUN_BLOCKED_WAITING_FOR_SAVE);
        return;
      }
      const execution = executionSubgraphFor(
        scope,
        nodes,
        edges,
        explicitNodeIds ? new Set(explicitNodeIds) : undefined,
      );
      const validationIssue = executionValidationIssue(
        scope,
        execution.nodes,
        execution.edges,
        origins,
        nodes,
        windowSizes,
        edges,
      );
      if (validationIssue) {
        if (validationIssue.nodeId) {
          setRunError(null);
          setNodes((current) =>
            current.map((node: WorkflowNode) =>
              node.id === validationIssue.nodeId
                ? {
                    ...node,
                    data: {
                      ...node.data,
                      execution: {
                        status: "failed",
                        error: validationIssue.message,
                      },
                    },
                  }
                : node,
            ),
          );
        } else {
          setRunError(validationIssue.message);
        }
        return;
      }

      const secretBackedNodes = execution.nodes
        .map((node: WorkflowNode) => ({
          node,
          inputs: nodeSecretInputs(node.data.spec),
        }))
        .filter(({ inputs }) => inputs.length > 0);
      for (const { node, inputs } of secretBackedNodes) {
        const savedNode = activeGraph.nodes.find(
          (candidate) => candidate.id === node.id,
        );
        const changedInput = inputs.find(
          (input: WorkflowNodeSecretInput) =>
            !nodeSecretBindingReady(
              input,
              {
                id: node.id,
                operator_id: node.data.spec.operator_id,
                operator_version: node.data.spec.operator_version,
                config: node.data.config,
              },
              savedNode,
            ),
        );
        if (changedInput) {
          setRunError(
            `Wait for the ${changedInput.title} binding to synchronize before running ${node.data.spec.title}.`,
          );
          return;
        }
      }
      const unavailableSecret = secretBackedNodes.find(({ node, inputs }) =>
        inputs.some(
          (input: WorkflowNodeSecretInput) =>
            nodeSecretStatuses[node.id]?.[input.name]?.state !== "configured",
        ),
      );
      if (unavailableSecret) {
        setRunError(
          `Configure every required secret for ${unavailableSecret.node.data.spec.title} before running.`,
        );
        return;
      }

      // "Run all out of date" names nothing: the server reads an empty list
      // as every root instance except engines, and plans only the stale part.
      const targets = scope === "all" ? [] : runTargetsFor(execution);
      const runs = runsRef.current;
      const targetIds = new Set(targets.map((target) => target.node_id));
      const key = JSON.stringify([
        activeGraph.graphId,
        scope === "all" ? "all" : [...targetIds].sort(),
      ]);
      if (runs.launching.has(key)) return;
      runs.launching.add(key);
      const launchOrder = ++runs.nextLaunch;
      const startedFingerprint = snapshotRef.current.fingerprint;
      setRunError(null);
      setAnnouncement("");
      let run: Run;
      try {
        run = await startRun(workspaceId, projectId, {
          graph_id: activeGraph.graphId,
          targets,
        });
      } catch (error) {
        if (!mountedRef.current || runs !== runsRef.current) return;
        if (error instanceof ApiError) {
          const rejection = runRejection(
            error,
            snapshotRef.current.activeGraph?.graphId === activeGraph.graphId
              ? nodes
              : undefined,
          );
          if (rejection.nodeId) {
            setRunError(rejection.message, rejection.nodeId);
          } else {
            setRunError(rejection.message);
          }
        } else {
          setRunError(
            error instanceof Error
              ? error.message
              : "The Run could not be started.",
          );
        }
        return;
      } finally {
        runs.launching.delete(key);
      }
      if (!mountedRef.current || runs !== runsRef.current) return;

      runs.own.set(run.id, {
        runId: run.id,
        scope,
        graphId: run.graph_id,
        targets: run.targets,
        startedFingerprint,
        status: run.status,
        stopping: false,
        progressSnapshot,
        quiet,
        launchOrder,
        createdAt: run.created_at,
      });
      publishOwnRuns();
      // A fast Run may already have emitted its last room event before POST returned.
      void settleOwnRun(run.id);
      await publishInstances();
    },
    [
      activeGraph,
      canRunSavedGraph,
      runBlockedReason,
      edges,
      nodeSecretStatuses,
      nodes,
      origins,
      windowSizes,
      projectId,
      publishInstances,
      publishOwnRuns,
      settleOwnRun,
      registryAvailable,
      setNodes,
      setRunError,
      workspaceId,
    ],
  );

  /**
   * Withdraw this tab's own demand.
   *
   * Only the Run this browser started, and only by its id: a computation another
   * Run still needs goes on, which is exactly why nothing here reaches for
   * "the" active Run.
   */
  const cancelCurrentRun = React.useCallback(
    async (runId = ownRun?.runId) => {
      if (!runId || !projectId) return;
      const runs = runsRef.current;
      const pending = runs.own.get(runId);
      if (!pending || pending.stopping) return;
      runs.own.set(runId, { ...pending, stopping: true });
      publishOwnRuns();
      try {
        const cancelled = await cancelRun(workspaceId, projectId, runId);
        const current = runs.own.get(runId);
        if (!mountedRef.current || !current || runs !== runsRef.current) return;
        if (isTerminalRunStatus(cancelled.status)) {
          finishOwnRun(runId, cancelled);
        } else {
          runs.own.set(runId, { ...current, status: cancelled.status });
          publishOwnRuns();
          setAnnouncement("Cancelling this Run.");
        }
        void refreshActiveRuns();
      } catch (error) {
        const current = runs.own.get(runId);
        if (!mountedRef.current || !current || runs !== runsRef.current) return;
        runs.own.set(runId, { ...current, stopping: false });
        publishOwnRuns();
        setRunError(
          error instanceof Error
            ? error.message
            : "The Run could not be cancelled.",
        );
      }
    },
    [
      finishOwnRun,
      ownRun?.runId,
      projectId,
      publishOwnRuns,
      refreshActiveRuns,
      setRunError,
      workspaceId,
    ],
  );

  const outcome = graphId ? (outcomesByGraph[graphId] ?? null) : null;
  const clearOutcome = React.useCallback((runId?: string) => {
    const openId = snapshotRef.current.activeGraph?.graphId;
    setOutcomesByGraph((current) => {
      if (runId) {
        let changed = false;
        const next: Record<string, OwnRunOutcome> = {};
        for (const [id, entry] of Object.entries(current)) {
          if (entry.runId === runId) {
            changed = true;
          } else {
            next[id] = entry;
          }
        }
        return changed ? next : current;
      }
      if (!openId || !(openId in current)) return current;
      const next = { ...current };
      delete next[openId];
      return next;
    });
  }, []);
  const running = ownRuns.length > 0;
  const runningScope = ownRun?.scope ?? null;
  /** Every active Run in this Project, preferring room metadata. */
  const visibleActiveRuns: readonly ActiveRunSummary[] = React.useMemo(() => {
    const summaries = new Map<string, ActiveRunSummary>();
    for (const run of roomActiveRuns ?? []) {
      summaries.set(run.run_id, run);
    }
    for (const run of activeRuns) {
      if (summaries.has(run.id)) continue;
      summaries.set(run.id, {
        run_id: run.id,
        graph_id: run.graph_id,
        targets: run.targets,
        starter: null,
        started_at: run.created_at,
        cancellable: true,
      });
    }
    for (const pending of ownRuns) {
      if (summaries.has(pending.runId)) continue;
      summaries.set(pending.runId, {
        run_id: pending.runId,
        graph_id: pending.graphId,
        targets: pending.targets,
        starter: null,
        started_at: pending.createdAt,
        cancellable: true,
      });
    }
    return [...summaries.values()];
  }, [activeRuns, ownRuns, roomActiveRuns]);

  return {
    running,
    runningScope,
    ownRuns,
    ownRunsOnOpenGraph,
    /** Newest launch on this Graph. Background Runs have no Stop button here. */
    ownRun,
    ownRunStatus: ownRun?.status ?? null,
    stoppingRunIds,
    activeRuns: visibleActiveRuns,
    instanceStateByNodeId,
    instanceStates,
    resultByNodeId,
    /** Re-read the Project after a change the room did not announce. */
    refresh,
    announcement,
    runWorkflow,
    cancelCurrentRun,
    /** How this tab's last Run ended; cleared by `clearOutcome`. */
    outcome,
    clearOutcome,
    /** A Stop was sent for this tab's Run and it has not ended yet. */
    stopping: ownRun?.stopping ?? false,
  };
}

export interface RunRejection {
  readonly message: string;
  /** The step on the current canvas that caused the rejection, when known. */
  readonly nodeId: string | null;
}

function configFieldTitle(rawSchema: unknown, fieldName: string): string {
  if (rawSchema && typeof rawSchema === "object") {
    const properties = (rawSchema as Record<string, unknown>)["properties"];
    if (properties && typeof properties === "object") {
      const property = (properties as Record<string, unknown>)[fieldName];
      if (property && typeof property === "object") {
        const title = (property as Record<string, unknown>)["title"];
        if (typeof title === "string" && title.trim() !== "") {
          return title.trim();
        }
      }
    }
  }
  return fieldName;
}

function fieldReasonFromDetail(
  detail: string | null,
  fieldName: string,
): string | null {
  if (!detail) return null;
  const marker = `${fieldName}: `;
  const index = detail.indexOf(marker);
  if (index === -1) return null;
  const raw = detail.slice(index + marker.length).trim();
  if (!raw) return null;
  return raw.replace(/\.+$/, "");
}

function formatInvalidNodeMessage(node: WorkflowNode, error: ApiError): string {
  const stepTitle = node.data.spec.title;
  if (error.field) {
    const fieldTitle = configFieldTitle(
      node.data.spec.config_schema,
      error.field,
    );
    const reason = fieldReasonFromDetail(error.detail || null, error.field);
    if (!reason) {
      return `${stepTitle}: check the “${fieldTitle}” setting.`;
    }
    if (/^(cannot|must|should|is|needs)\b/i.test(reason)) {
      return `${stepTitle}: “${fieldTitle}” ${reason}.`;
    }
    return `${stepTitle}: “${fieldTitle}” — ${reason}.`;
  }
  const detail = error.detail?.trim();
  if (!detail) {
    return `${stepTitle} cannot be run as it is configured.`;
  }
  const colonPrefix = detail.match(
    /^Node\s+'[^']+'\s+config does not satisfy operator\s+[^:]+:\s*(.+)$/,
  );
  if (colonPrefix?.[1]) {
    const summary = colonPrefix[1].trim().replace(/\.+$/, "");
    return `${stepTitle}: ${summary}.`;
  }
  return `${stepTitle}: ${detail}`;
}

const SERVICE_NODE_DETAIL = /\bis a service node\b/;

/**
 * The server's `invalid_document` sentence for a step that is not on this
 * canvas, without the raw node id it opens with. Such a step belongs to another
 * graph of the Project, so the id means nothing to a person here.
 */
function formatOffCanvasInvalidMessage(error: ApiError): string | null {
  const detail = error.detail?.trim();
  const otherGraphStep = "A step in another graph";
  if (detail) {
    const config = detail.match(
      /^Node\s+'[^']+'\s+config does not satisfy operator\s+[^:]+:\s*(.+)$/,
    );
    if (config?.[1]) {
      const summary = config[1].trim().replace(/\.+$/, "");
      return error.nodeId
        ? `${otherGraphStep} has an invalid setting: ${summary}.`
        : `${summary}.`;
    }
    const ofGraph = detail.match(
      /^Node\s+'[^']+'\s+of graph\s+'[^']+'\s+(.+)$/,
    );
    if (ofGraph?.[1]) {
      return `${otherGraphStep} ${ofGraph[1].trim().replace(/\.+$/, "")}.`;
    }
  }
  if (error.nodeId && (!detail || detail.includes(error.nodeId))) {
    return `${otherGraphStep} cannot be run as it is configured.`;
  }
  return detail || null;
}

/**
 * A rejected Run, in the words a person can act on, together with the canvas
 * node id when the rejection points at a step on the current canvas.
 */
export function runRejection(
  error: ApiError,
  nodes?: readonly WorkflowNode[],
): RunRejection {
  const rejectionCode = error.extensions?.["rejection_code"];
  const code =
    typeof rejectionCode === "string"
      ? rejectionCode
      : typeof error.code === "string"
        ? error.code
        : null;
  const message = error.detail ? error.detail : null;
  const matchedNode =
    error.nodeId && nodes
      ? (nodes.find((candidate) => candidate.id === error.nodeId) ?? null)
      : null;

  if (error.detail && SERVICE_NODE_DETAIL.test(error.detail)) {
    return matchedNode
      ? {
          message: `${matchedNode.data.spec.title} is an engine and runs through the step connected to it.`,
          nodeId: matchedNode.id,
        }
      : {
          message:
            "An engine in this run runs through the step connected to it.",
          nodeId: null,
        };
  }

  switch (code) {
    case "unknown_graph":
      return {
        message:
          "This canvas is no longer in the project. Reload before running.",
        nodeId: null,
      };
    case "unknown_target":
      return {
        message:
          "A step in this run is no longer on the canvas. Select the steps again.",
        nodeId: null,
      };
    case "unknown_operator":
      return {
        message:
          message ??
          "A step in this run is not available. Remove it, or restore the plugin it came from.",
        nodeId: matchedNode?.id ?? null,
      };
    case "invalid_document":
      if (matchedNode) {
        return {
          message: formatInvalidNodeMessage(matchedNode, error),
          nodeId: matchedNode.id,
        };
      }
      return {
        message:
          formatOffCanvasInvalidMessage(error) ??
          "This canvas cannot be run as it is saved.",
        nodeId: null,
      };
    default:
      return {
        message: message ?? error.message,
        nodeId: matchedNode?.id ?? null,
      };
  }
}

/**
 * A rejected Run, in the words a person can act on.
 *
 * The `code` is the stable half — the server's detail sentence is prose it may
 * rewrite — so the codes a caller can do something about get their own sentence,
 * and the rest fall back to what the server actually said.
 */
export function runRejectionMessage(
  error: ApiError,
  nodes?: readonly WorkflowNode[],
): string {
  return runRejection(error, nodes).message;
}

export type { InstanceState };
