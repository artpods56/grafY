"use client";

import * as React from "react";

import { useEffectReducer } from "@/lib/state/use-effect-reducer";

import { createUuid } from "../../authoring/uuid";
import type { UnsavedCountChangeReason } from "../stage/DecisionQueueBridge";
import {
  decisionLeaveReducer,
  INITIAL_DECISION_LEAVE_STATE,
  type DecisionLeaveEffect,
  type DecisionLeaveState,
  type DecisionScope,
  type LeaveIntent,
} from "./decision-leave-reducer";

export interface UseDecisionLeaveInput {
  readonly scope: DecisionScope;
  readonly onExecute: (intent: LeaveIntent) => void;
}

export interface DecisionLeaveController {
  readonly state: DecisionLeaveState;
  readonly unsavedCount: number;
  readonly reportUnsavedCount: (
    count: number,
    reason?: UnsavedCountChangeReason,
  ) => void;
  readonly request: (intent: LeaveIntent) => void;
  readonly confirm: () => void;
  readonly cancel: () => void;
}

/**
 * React adapter over `decisionLeaveReducer`. Owns the live unsaved decision
 * count (ignoring unmount/resubscription cleanup-0 noise while confirming),
 * invalidates stale prompts on scope change or queue close, and executes a
 * confirmed `LeaveIntent` at most once.
 *
 * Separate from `useSavedGraphLifecycle.leaveRequest`, which guards unsaved
 * local draft unload on browser/project navigation.
 */
export function useDecisionLeave(
  input: UseDecisionLeaveInput,
): DecisionLeaveController {
  const { scope, onExecute } = input;
  const scopeKey = `${scope.projectId ?? ""}\n${scope.graphId ?? ""}\n${scope.nodeId ?? ""}`;
  const [reported, setReported] = React.useState<{
    readonly scopeKey: string;
    readonly count: number;
  }>({ scopeKey, count: 0 });
  const unsavedCount =
    scope.nodeId === null || reported.scopeKey !== scopeKey
      ? 0
      : reported.count;
  const unsavedCountRef = React.useRef(unsavedCount);
  const scopeKeyRef = React.useRef(scopeKey);
  const scopeRef = React.useRef(scope);
  const onExecuteRef = React.useRef(onExecute);

  React.useLayoutEffect(() => {
    unsavedCountRef.current = unsavedCount;
    scopeKeyRef.current = scopeKey;
    scopeRef.current = scope;
    onExecuteRef.current = onExecute;
  });

  const runEffect = React.useCallback((effect: DecisionLeaveEffect) => {
    if (effect.kind === "execute") {
      onExecuteRef.current(effect.intent);
    }
  }, []);

  const [state, dispatch] = useEffectReducer(
    decisionLeaveReducer,
    INITIAL_DECISION_LEAVE_STATE,
    runEffect,
    { flush: "sync" },
  );
  const stateRef = React.useRef(state);
  React.useLayoutEffect(() => {
    stateRef.current = state;
  });

  React.useEffect(() => {
    dispatch({
      kind: "scopeChanged",
      scope: {
        projectId: scope.projectId,
        graphId: scope.graphId,
        nodeId: scope.nodeId,
      },
    });
  }, [dispatch, scope.graphId, scope.nodeId, scope.projectId]);

  React.useEffect(() => {
    if (scope.nodeId === null) {
      dispatch({ kind: "queueClosed" });
    }
  }, [dispatch, scope.nodeId]);

  const reportUnsavedCount = React.useCallback(
    (count: number, reason: UnsavedCountChangeReason = "live") => {
      const normalized = Math.max(0, count);
      const currentScopeKey = scopeKeyRef.current;
      if (reason === "cleanup") {
        // Effect cleanup on unmount or re-subscription must never dismiss an
        // open leave confirmation; only clear the badge when idle.
        if (stateRef.current.kind !== "confirming") {
          unsavedCountRef.current = 0;
          setReported({ scopeKey: currentScopeKey, count: 0 });
        }
        dispatch({
          kind: "unsavedCountChanged",
          count: 0,
          reason: "cleanup",
        });
        return;
      }
      unsavedCountRef.current = normalized;
      setReported({ scopeKey: currentScopeKey, count: normalized });
      dispatch({
        kind: "unsavedCountChanged",
        count: normalized,
        reason: normalized === 0 ? "saved" : "edit",
      });
    },
    [dispatch],
  );

  const request = React.useCallback(
    (intent: LeaveIntent) => {
      dispatch({
        kind: "request",
        requestId: createUuid(),
        intent,
        unsavedCount: unsavedCountRef.current,
        scope: scopeRef.current,
      });
    },
    [dispatch],
  );

  const confirm = React.useCallback(() => {
    const current = stateRef.current;
    if (current.kind !== "confirming") return;
    dispatch({ kind: "confirm", requestId: current.requestId });
  }, [dispatch]);

  const cancel = React.useCallback(() => {
    dispatch({ kind: "cancel" });
  }, [dispatch]);

  return {
    state,
    unsavedCount,
    reportUnsavedCount,
    request,
    confirm,
    cancel,
  };
}
