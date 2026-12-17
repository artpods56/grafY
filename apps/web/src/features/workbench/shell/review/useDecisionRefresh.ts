"use client";

import * as React from "react";

import type { CollaborativeHead } from "@/lib/api";
import { useEffectReducer } from "@/lib/state/use-effect-reducer";

import { cardArtifactRefs } from "../../artifacts/artifact-card";
import type { AuthoringCommitResult } from "../../authoring/workbench-authoring-commands";
import { DECISION_DECISIONS_PORT } from "../stage/stage-sources";
import {
  decisionRefreshReducer,
  INITIAL_DECISION_REFRESH_STATE,
  resolveLiveDecisionRefreshTargets,
  type DecisionRefreshEffect,
  type DecisionRefreshEnvironment,
} from "./decision-refresh-reducer";

/**
 * Reads the persisted decisions artifact id for `nodeId` from the confirmed
 * collaborative head (for saved Projects) or the local decisions origin (for
 * unsaved drafts).
 */
export function confirmedDecisionsArtifactId(input: {
  readonly projectId: string | null;
  readonly graphId: string | null;
  readonly nodeId: string | null;
  readonly head: CollaborativeHead | null;
  readonly localDecisionsArtifactId: string | null;
}): string | null {
  const { projectId, graphId, nodeId, head, localDecisionsArtifactId } = input;
  if (!nodeId) return null;
  if (projectId === null) return localDecisionsArtifactId;
  if (!head || !graphId) return null;
  const graph = head.document.graphs.find((entry) => entry.id === graphId);
  if (!graph) return null;
  const origin = graph.document.origins.find(
    (entry) =>
      entry.to_node === nodeId && entry.to_port === DECISION_DECISIONS_PORT,
  );
  if (!origin) return null;
  return cardArtifactRefs(origin.value)[0]?.artifact_id ?? null;
}

export interface UseDecisionRefreshInput {
  readonly projectId: string | null;
  readonly graphId: string | null;
  readonly activeQueueNodeId: string | null;
  readonly head: CollaborativeHead | null;
  readonly localDecisionsArtifactId: string | null;
  readonly hasPendingCommands: boolean;
  readonly canRunSavedGraph: boolean;
  readonly running: boolean;
  readonly downstreamAllCheap: boolean;
  readonly downstreamTargets: readonly string[];
  readonly runSelected: (nodeIds: readonly string[]) => void | Promise<unknown>;
}

export interface DecisionRefreshController {
  readonly onCommitConfirmed: (args: {
    readonly projectId: string | null;
    readonly nodeId: string;
    readonly artifactId: string;
    readonly targets: readonly string[];
    readonly commit: AuthoringCommitResult | undefined;
  }) => void;
}

/**
 * Coordinates automatic cheap-downstream refresh after a confirmed decision
 * save. Never treats an empty outbox as persistence proof: arms only on an
 * explicit confirmed commit receipt and fires once the confirmed head covers
 * that epoch, sequence, and decisions artifact id.
 */
export function useDecisionRefresh(
  input: UseDecisionRefreshInput,
): DecisionRefreshController {
  const {
    projectId,
    graphId,
    activeQueueNodeId,
    head,
    localDecisionsArtifactId,
    hasPendingCommands,
    canRunSavedGraph,
    running,
    downstreamAllCheap,
    downstreamTargets,
    runSelected,
  } = input;

  const headDecisionsArtifactId = React.useMemo(
    () =>
      confirmedDecisionsArtifactId({
        projectId,
        graphId,
        nodeId: activeQueueNodeId,
        head,
        localDecisionsArtifactId,
      }),
    [activeQueueNodeId, graphId, head, localDecisionsArtifactId, projectId],
  );

  // Reserve the Run synchronously from launch start until `runSelected` settles
  // so rapid back-to-back saves cannot start overlapping Runs while `startRun`
  // is still in flight.
  const [launchInFlight, setLaunchInFlight] = React.useState(false);
  const launchInFlightRef = React.useRef(false);
  const mountedRef = React.useRef(true);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const env = React.useMemo<DecisionRefreshEnvironment>(
    () => ({
      projectId,
      graphId,
      activeQueueNodeId,
      headRoomEpoch: projectId === null ? null : (head?.room_epoch ?? null),
      headSequence:
        projectId === null ? null : (head?.collaboration_sequence ?? null),
      headDecisionsArtifactId,
      hasPendingCommands,
      canRunSavedGraph,
      running: running || launchInFlight,
      downstreamAllCheap,
      downstreamTargets,
    }),
    [
      activeQueueNodeId,
      canRunSavedGraph,
      downstreamAllCheap,
      downstreamTargets,
      graphId,
      hasPendingCommands,
      head?.collaboration_sequence,
      head?.room_epoch,
      headDecisionsArtifactId,
      launchInFlight,
      projectId,
      running,
    ],
  );

  const liveRef = React.useRef({ env, runSelected });
  React.useLayoutEffect(() => {
    liveRef.current = { env, runSelected };
  });

  const runEffect = React.useCallback((effect: DecisionRefreshEffect) => {
    if (effect.kind !== "runSelected") return;
    if (launchInFlightRef.current) return;
    const live = liveRef.current;
    const liveTargets = resolveLiveDecisionRefreshTargets(effect, live.env);
    if (!liveTargets) return;
    launchInFlightRef.current = true;
    setLaunchInFlight(true);
    let launched: void | Promise<unknown>;
    try {
      launched = live.runSelected(liveTargets);
    } catch {
      launchInFlightRef.current = false;
      if (mountedRef.current) setLaunchInFlight(false);
      return;
    }
    void Promise.resolve(launched)
      .catch(() => {})
      .finally(() => {
        launchInFlightRef.current = false;
        if (mountedRef.current) setLaunchInFlight(false);
      });
  }, []);

  const [, dispatch] = useEffectReducer(
    decisionRefreshReducer,
    INITIAL_DECISION_REFRESH_STATE,
    runEffect,
  );

  React.useEffect(() => {
    dispatch({ kind: "scopeChanged", projectId, graphId });
  }, [dispatch, graphId, projectId]);

  React.useEffect(() => {
    if (activeQueueNodeId === null) {
      dispatch({ kind: "queueClosed" });
    }
  }, [activeQueueNodeId, dispatch]);

  React.useEffect(() => {
    dispatch({ kind: "environmentChanged", env });
  }, [dispatch, env]);

  const onCommitConfirmed = React.useCallback(
    ({
      projectId: savedProjectId,
      nodeId,
      artifactId,
      targets,
      commit,
    }: {
      readonly projectId: string | null;
      readonly nodeId: string;
      readonly artifactId: string;
      readonly targets: readonly string[];
      readonly commit: AuthoringCommitResult | undefined;
    }) => {
      if (!commit || commit.kind === "noop") return;
      const liveEnv = liveRef.current.env;
      if (commit.kind === "confirmed") {
        dispatch({
          kind: "commitConfirmed",
          operationId: commit.commandId,
          projectId: savedProjectId,
          graphId: commit.graphId,
          nodeId,
          artifactId,
          confirmedRoomEpoch: commit.roomEpoch,
          confirmedSequence: commit.sequence,
          targets,
          env: liveEnv,
        });
        return;
      }
      dispatch({
        kind: "commitConfirmed",
        operationId: `local:${artifactId}`,
        projectId: savedProjectId,
        graphId: commit.graphId ?? liveEnv.graphId,
        nodeId,
        artifactId,
        confirmedRoomEpoch: null,
        confirmedSequence: null,
        targets,
        env: liveEnv,
      });
    },
    [dispatch],
  );

  return { onCommitConfirmed };
}
