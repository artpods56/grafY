import type { ArtifactRef } from "@/lib/api";
import type { ExecEffect } from "@/lib/state/effect-reducer";

import { isDecisionTable, type PaneSource } from "../stage/stage-types";
import type { ReviewFilter } from "./review-reducer";

/**
 * The exit guard for unsaved decision-queue edits, as a pure reducer.
 * `Workbench.tsx` held it as `decisionLeave: { count, proceed: () => void }`:
 * a captured closure whose intent was invisible, untestable, and impossible
 * to invalidate when the scope moved underneath it. Here the deferred
 * navigation is a typed `LeaveIntent`, the confirmation names the scope it
 * belongs to, and every effect (executing the intent) is plain data.
 *
 * No React, no DOM, no router: the host adapter maps `execute` back onto the
 * navigation callbacks.
 */

/** What the guard belongs to: a Project/Graph and the queued step. */
export interface DecisionScope {
  readonly projectId: string | null;
  readonly graphId: string | null;
  readonly nodeId: string | null;
}

/** One navigation or pane action that might take the review off the Stage. */
export type LeaveIntent =
  | { readonly kind: "closeStage" }
  | { readonly kind: "openGraph"; readonly graphId: string }
  | { readonly kind: "openGraphInCanvas"; readonly graphId: string }
  | { readonly kind: "addGraph" }
  | { readonly kind: "duplicateGraph"; readonly graphId: string }
  | { readonly kind: "deleteGraph"; readonly graphId: string }
  | {
      readonly kind: "openCall";
      readonly nodeId: string;
      readonly calleeGraphId: string;
    }
  | { readonly kind: "backFromCall" }
  | { readonly kind: "navigate"; readonly href: string }
  | { readonly kind: "showStep"; readonly nodeId: string }
  | {
      readonly kind: "showFileUse";
      readonly graphId: string;
      readonly cardId?: string | null;
      readonly nodeId?: string | null;
    }
  | { readonly kind: "openSources"; readonly sources: readonly PaneSource[] }
  | {
      readonly kind: "openReview";
      readonly nodeId: string;
      readonly port: string;
      readonly filter?: ReviewFilter;
      readonly edit?: boolean;
      readonly index?: number;
      readonly compare?: string;
      readonly history?: string;
    }
  | { readonly kind: "openDecisionQueue"; readonly nodeId: string }
  | {
      readonly kind: "startTableReview";
      readonly source: PaneSource;
      readonly artifact: ArtifactRef;
    }
  | {
      readonly kind: "openSavedView";
      readonly viewId: string;
      readonly keepsDecisionQueue: boolean;
    }
  | {
      readonly kind: "resetSavedView";
      readonly viewId: string;
      readonly keepsDecisionQueue: boolean;
    }
  | {
      readonly kind: "deleteSavedView";
      readonly viewId: string;
      readonly isActive: boolean;
    }
  | {
      readonly kind: "duplicateSavedView";
      readonly viewId: string;
      readonly keepsDecisionQueue: boolean;
    }
  | { readonly kind: "openBlankView" }
  | {
      readonly kind: "closePane";
      readonly paneId: string;
      readonly isDecisionPane: boolean;
    }
  | {
      readonly kind: "replacePane";
      readonly paneId: string;
      readonly source: PaneSource;
      readonly isDecisionPane: boolean;
      readonly keepsDecisionQueue?: boolean;
    }
  | { readonly kind: "followView"; readonly sessionId: string }
  | {
      readonly kind: "adoptStageUrl";
      readonly requestId: string;
      readonly targetQueueNodeId: string | null;
    };

/**
 * Whether the intent leaves the decision queue mounted, so the guard never
 * interrupts it: keeping views, deleting inactive views, and pane actions
 * that do not touch the decision pane (or keep showing the same queue).
 */
export function intentPreservesDecisions(
  intent: LeaveIntent,
  scope: DecisionScope,
): boolean {
  switch (intent.kind) {
    case "openSavedView":
    case "resetSavedView":
    case "duplicateSavedView":
      return intent.keepsDecisionQueue;
    case "deleteSavedView":
      return !intent.isActive;
    case "closePane":
      return !intent.isDecisionPane;
    case "replacePane":
      if (intent.keepsDecisionQueue !== undefined) {
        return intent.keepsDecisionQueue;
      }
      return (
        !intent.isDecisionPane ||
        (isDecisionTable(intent.source) &&
          scope.nodeId !== null &&
          intent.source.nodeId === scope.nodeId)
      );
    case "openDecisionQueue":
      return scope.nodeId !== null && intent.nodeId === scope.nodeId;
    case "adoptStageUrl":
      return scope.nodeId !== null && intent.targetQueueNodeId === scope.nodeId;
    default:
      return false;
  }
}

export type DecisionLeaveState =
  | { readonly kind: "idle" }
  | {
      readonly kind: "confirming";
      readonly requestId: string;
      readonly scope: DecisionScope;
      readonly count: number;
      readonly intent: LeaveIntent;
    };

export const INITIAL_DECISION_LEAVE_STATE: DecisionLeaveState = {
  kind: "idle",
};

export type DecisionLeaveAction =
  | {
      readonly kind: "request";
      readonly requestId: string;
      readonly intent: LeaveIntent;
      readonly unsavedCount: number;
      readonly scope: DecisionScope;
    }
  | { readonly kind: "confirm"; readonly requestId?: string }
  | { readonly kind: "cancel" }
  | { readonly kind: "scopeChanged"; readonly scope: DecisionScope }
  | {
      readonly kind: "unsavedCountChanged";
      readonly count: number;
      readonly reason: "edit" | "saved" | "discarded" | "cleanup";
    }
  | { readonly kind: "queueClosed" };

export type DecisionLeaveEffect = {
  readonly kind: "execute";
  readonly intent: LeaveIntent;
};

export function decisionLeaveReducer(
  state: DecisionLeaveState,
  action: DecisionLeaveAction,
  exec: ExecEffect<DecisionLeaveEffect>,
): DecisionLeaveState {
  switch (action.kind) {
    case "request": {
      // A second navigation while the person is being asked must not
      // silently replace the question they are answering.
      if (state.kind === "confirming") return state;
      if (
        action.unsavedCount <= 0 ||
        intentPreservesDecisions(action.intent, action.scope)
      ) {
        exec({ kind: "execute", intent: action.intent });
        return state;
      }
      return {
        kind: "confirming",
        requestId: action.requestId,
        scope: action.scope,
        count: action.unsavedCount,
        intent: action.intent,
      };
    }
    case "confirm": {
      if (state.kind !== "confirming") return state;
      if (
        action.requestId !== undefined &&
        action.requestId !== state.requestId
      ) {
        return state;
      }
      exec({ kind: "execute", intent: state.intent });
      return INITIAL_DECISION_LEAVE_STATE;
    }
    case "cancel":
      return INITIAL_DECISION_LEAVE_STATE;
    case "scopeChanged": {
      if (state.kind !== "confirming") return state;
      if (
        action.scope.projectId === state.scope.projectId &&
        action.scope.graphId === state.scope.graphId &&
        action.scope.nodeId === state.scope.nodeId
      ) {
        return state;
      }
      return INITIAL_DECISION_LEAVE_STATE;
    }
    case "unsavedCountChanged": {
      // `DecisionQueueBridge` reports 0 from its effect cleanup whenever the
      // subscription re-subscribes; that is not the person saving or
      // discarding, and must not dismiss the confirmation they are reading.
      if (action.reason === "cleanup") return state;
      if (state.kind !== "confirming") return state;
      if (action.count <= 0) return INITIAL_DECISION_LEAVE_STATE;
      if (action.count === state.count) return state;
      return { ...state, count: action.count };
    }
    case "queueClosed":
      if (state.kind !== "confirming") return state;
      return INITIAL_DECISION_LEAVE_STATE;
  }
}
