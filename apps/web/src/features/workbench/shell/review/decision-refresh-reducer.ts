import type { ExecEffect } from "@/lib/state/effect-reducer";

/**
 * Downstream auto-refresh after a decision save, as a pure reducer.
 * `Workbench.tsx` held this in a `pendingDecisionRefreshRef` plus a
 * `decisionSaveEpoch` counter compared against room state on every change.
 *
 * The invariant the counter could not state: an empty pending room queue is a
 * readiness condition, never proof of persistence. A refresh therefore arms
 * only on an explicit `commitConfirmed` carrying the confirmed operation's
 * identity and sequence; `environmentChanged` only re-checks readiness, and
 * the armed request is consumed exactly when every condition holds:
 *
 * - the head sequence has reached the confirmed sequence (the commit persisted),
 * - the head's decisions artifact is the one that was committed,
 * - the room has no pending commands, the graph can run, and the refresh targets are idle,
 * - the queue is still open on the saved node and its downstream is still cheap.
 *
 * Then — and only then — it emits one `runSelected` for the currently
 * validated cheap targets and returns to idle.
 */

export interface PendingDecisionRefresh {
  readonly operationId: string;
  readonly projectId: string | null;
  readonly graphId: string | null;
  readonly nodeId: string;
  readonly artifactId: string;
  /** The room epoch the commit landed in; null for a local draft. */
  readonly confirmedRoomEpoch: string | null;
  /** The sequence the commit landed at; null for a local draft. */
  readonly confirmedSequence: number | null;
  readonly targets: readonly string[];
}

export type DecisionRefreshState =
  | { readonly kind: "idle" }
  | { readonly kind: "waiting"; readonly pending: PendingDecisionRefresh };

export const INITIAL_DECISION_REFRESH_STATE: DecisionRefreshState = {
  kind: "idle",
};

/** What the room and the Run affordance currently look like. */
export interface DecisionRefreshEnvironment {
  readonly projectId: string | null;
  readonly graphId: string | null;
  readonly activeQueueNodeId: string | null;
  readonly headRoomEpoch: string | null;
  readonly headSequence: number | null;
  readonly headDecisionsArtifactId: string | null;
  readonly hasPendingCommands: boolean;
  readonly canRunSavedGraph: boolean;
  /** A refresh is launching or a Run already covers its downstream targets. */
  readonly refreshBusy: boolean;
  readonly downstreamAllCheap: boolean;
  readonly downstreamTargets: readonly string[];
}

export type DecisionRefreshAction =
  | {
      readonly kind: "commitConfirmed";
      readonly operationId: string;
      readonly projectId: string | null;
      readonly graphId: string | null;
      readonly nodeId: string;
      readonly artifactId: string;
      readonly confirmedRoomEpoch: string | null;
      readonly confirmedSequence: number | null;
      readonly targets: readonly string[];
      readonly env: DecisionRefreshEnvironment;
    }
  | { readonly kind: "commitRejected"; readonly operationId: string }
  | {
      readonly kind: "environmentChanged";
      readonly env: DecisionRefreshEnvironment;
    }
  | { readonly kind: "queueClosed" }
  | {
      readonly kind: "scopeChanged";
      readonly projectId: string | null;
      readonly graphId: string | null;
    };

export type DecisionRefreshEffect = {
  readonly kind: "runSelected";
  readonly operationId: string;
  readonly projectId: string | null;
  readonly graphId: string | null;
  readonly nodeId: string;
  readonly artifactId: string;
  readonly confirmedRoomEpoch: string | null;
  readonly confirmedSequence: number | null;
  readonly nodeIds: readonly string[];
};

/**
 * Re-validates a queued `runSelected` effect against the live environment right
 * before launching a Run. Returns the current cheap downstream targets when the
 * effect is still valid, or null if the Graph, queue, epoch, artifact, or
 * cheapness changed between reducer transition and effect execution.
 */
export function resolveLiveDecisionRefreshTargets(
  effect: DecisionRefreshEffect,
  env: DecisionRefreshEnvironment,
): readonly string[] | null {
  if (
    effect.projectId !== env.projectId ||
    effect.graphId !== env.graphId ||
    effect.nodeId !== env.activeQueueNodeId ||
    !env.downstreamAllCheap ||
    env.downstreamTargets.length === 0 ||
    env.hasPendingCommands ||
    !env.canRunSavedGraph ||
    env.refreshBusy
  ) {
    return null;
  }
  if (
    effect.confirmedRoomEpoch !== null &&
    env.headRoomEpoch !== effect.confirmedRoomEpoch
  ) {
    return null;
  }
  if (
    effect.confirmedSequence !== null &&
    (env.headSequence === null || env.headSequence < effect.confirmedSequence)
  ) {
    return null;
  }
  if (env.headDecisionsArtifactId !== effect.artifactId) {
    return null;
  }
  return [...env.downstreamTargets];
}

/**
 * Re-check an armed request against the environment: invalidate it when it no
 * longer describes the open queue (or the room epoch reset), keep it waiting
 * while the room is not ready, and otherwise consume it with exactly one
 * `runSelected`.
 */
function evaluateWaiting(
  pending: PendingDecisionRefresh,
  env: DecisionRefreshEnvironment,
  exec: ExecEffect<DecisionRefreshEffect>,
  existingWaiting?: Extract<DecisionRefreshState, { kind: "waiting" }>,
): DecisionRefreshState {
  if (
    pending.projectId !== env.projectId ||
    pending.graphId !== env.graphId ||
    pending.nodeId !== env.activeQueueNodeId ||
    !env.downstreamAllCheap ||
    env.downstreamTargets.length === 0 ||
    (pending.confirmedRoomEpoch !== null &&
      env.headRoomEpoch !== null &&
      env.headRoomEpoch !== pending.confirmedRoomEpoch)
  ) {
    return INITIAL_DECISION_REFRESH_STATE;
  }
  if (
    env.hasPendingCommands ||
    !env.canRunSavedGraph ||
    env.refreshBusy ||
    (pending.confirmedRoomEpoch !== null && env.headRoomEpoch === null) ||
    (pending.confirmedSequence !== null &&
      (env.headSequence === null ||
        env.headSequence < pending.confirmedSequence)) ||
    env.headDecisionsArtifactId !== pending.artifactId
  ) {
    return existingWaiting ?? { kind: "waiting", pending };
  }
  exec({
    kind: "runSelected",
    operationId: pending.operationId,
    projectId: pending.projectId,
    graphId: pending.graphId,
    nodeId: pending.nodeId,
    artifactId: pending.artifactId,
    confirmedRoomEpoch: pending.confirmedRoomEpoch,
    confirmedSequence: pending.confirmedSequence,
    nodeIds: [...env.downstreamTargets],
  });
  return INITIAL_DECISION_REFRESH_STATE;
}

export function decisionRefreshReducer(
  state: DecisionRefreshState,
  action: DecisionRefreshAction,
  exec: ExecEffect<DecisionRefreshEffect>,
): DecisionRefreshState {
  switch (action.kind) {
    case "commitConfirmed": {
      if (
        action.targets.length === 0 ||
        action.projectId !== action.env.projectId ||
        action.graphId !== action.env.graphId ||
        action.nodeId !== action.env.activeQueueNodeId ||
        !action.env.downstreamAllCheap
      ) {
        return INITIAL_DECISION_REFRESH_STATE;
      }
      const pending: PendingDecisionRefresh = {
        operationId: action.operationId,
        projectId: action.projectId,
        graphId: action.graphId,
        nodeId: action.nodeId,
        artifactId: action.artifactId,
        confirmedRoomEpoch: action.confirmedRoomEpoch,
        confirmedSequence: action.confirmedSequence,
        targets: action.targets,
      };
      return evaluateWaiting(pending, action.env, exec);
    }
    case "commitRejected": {
      if (
        state.kind === "waiting" &&
        state.pending.operationId === action.operationId
      ) {
        return INITIAL_DECISION_REFRESH_STATE;
      }
      return state;
    }
    case "environmentChanged": {
      if (state.kind !== "waiting") return state;
      return evaluateWaiting(state.pending, action.env, exec, state);
    }
    case "queueClosed": {
      if (state.kind !== "waiting") return state;
      return INITIAL_DECISION_REFRESH_STATE;
    }
    case "scopeChanged": {
      if (state.kind !== "waiting") return state;
      if (
        state.pending.projectId === action.projectId &&
        state.pending.graphId === action.graphId
      ) {
        return state;
      }
      return INITIAL_DECISION_REFRESH_STATE;
    }
  }
}
