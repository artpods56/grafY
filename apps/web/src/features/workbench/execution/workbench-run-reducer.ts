import type { EffectReducer } from "@/lib/state/effect-reducer";

import type { RunScope } from "./execution-plan";

export interface WorkbenchRunState {
  readonly error: string | null;
  /** The step a run rejection points at, when one is on the canvas. */
  readonly errorNodeId: string | null;
  /** Run ids with a cancel request in flight. Two nodes can cancel at once. */
  readonly cancellingRunIds: readonly string[];
  readonly running: boolean;
  readonly runningScope: RunScope | null;
  readonly announcement: string;
}

export type WorkbenchRunAction =
  | {
      readonly kind: "setError";
      readonly message: string | null;
      readonly nodeId?: string | null;
    }
  | { readonly kind: "clearError" }
  | { readonly kind: "dismissError"; readonly message: string }
  | {
      readonly kind: "requestRun";
      readonly scope: RunScope;
      readonly explicitNodeIds?: readonly string[];
      /** With the scope `all`, only the steps of this Graph. */
      readonly graphId?: string;
      readonly quiet?: boolean;
      readonly progressSnapshot?: readonly string[];
    }
  | {
      readonly kind: "syncExecution";
      readonly running: boolean;
      readonly runningScope: RunScope | null;
      readonly announcement: string;
    }
  | {
      readonly kind: "requestCancelRun";
      readonly runId: string;
      readonly projectId: string | null;
    }
  | { readonly kind: "cancelRunSucceeded"; readonly runId: string }
  | {
      readonly kind: "cancelRunFailed";
      readonly runId: string;
      readonly message: string;
    }
  | { readonly kind: "resetForProject"; readonly projectId: string | null };

export type WorkbenchRunEffect =
  | { readonly kind: "clearAuthoringError" }
  | { readonly kind: "clearAuthoringErrorIfMatches"; readonly message: string }
  | {
      readonly kind: "startRunWorkflow";
      readonly scope: RunScope;
      readonly explicitNodeIds?: readonly string[];
      /** With the scope `all`, only the steps of this Graph. */
      readonly graphId?: string;
      readonly quiet?: boolean;
      readonly progressSnapshot?: readonly string[];
    }
  | {
      readonly kind: "cancelGraphRun";
      readonly projectId: string;
      readonly runId: string;
    };

export function initialWorkbenchRunState(): WorkbenchRunState {
  return {
    error: null,
    errorNodeId: null,
    cancellingRunIds: [],
    running: false,
    runningScope: null,
    announcement: "",
  };
}

export const workbenchRunReducer: EffectReducer<
  WorkbenchRunState,
  WorkbenchRunAction,
  WorkbenchRunEffect
> = (state, action, exec) => {
  switch (action.kind) {
    case "setError": {
      const nextNodeId =
        action.message === null ? null : (action.nodeId ?? null);
      return state.error === action.message && state.errorNodeId === nextNodeId
        ? state
        : { ...state, error: action.message, errorNodeId: nextNodeId };
    }
    case "clearError":
      exec({ kind: "clearAuthoringError" });
      return state.error === null && state.errorNodeId === null
        ? state
        : { ...state, error: null, errorNodeId: null };
    case "dismissError":
      exec({
        kind: "clearAuthoringErrorIfMatches",
        message: action.message,
      });
      return state.error === action.message
        ? { ...state, error: null, errorNodeId: null }
        : state;
    case "requestRun":
      exec({
        kind: "startRunWorkflow",
        scope: action.scope,
        explicitNodeIds: action.explicitNodeIds,
        progressSnapshot: action.progressSnapshot,
        ...(action.quiet ? { quiet: true } : {}),
        ...(action.graphId ? { graphId: action.graphId } : {}),
      });
      return state;
    case "syncExecution":
      if (
        state.running === action.running &&
        state.runningScope === action.runningScope &&
        state.announcement === action.announcement
      ) {
        return state;
      }
      return {
        ...state,
        running: action.running,
        runningScope: action.runningScope,
        announcement: action.announcement,
      };
    case "requestCancelRun":
      if (!action.projectId || state.cancellingRunIds.includes(action.runId)) {
        return state;
      }
      exec({
        kind: "cancelGraphRun",
        projectId: action.projectId,
        runId: action.runId,
      });
      return {
        ...state,
        cancellingRunIds: [...state.cancellingRunIds, action.runId],
      };
    case "cancelRunSucceeded":
    case "cancelRunFailed":
      if (!state.cancellingRunIds.includes(action.runId)) return state;
      return {
        ...state,
        cancellingRunIds: state.cancellingRunIds.filter(
          (runId) => runId !== action.runId,
        ),
        error: action.kind === "cancelRunFailed" ? action.message : state.error,
        errorNodeId:
          action.kind === "cancelRunFailed" ? null : state.errorNodeId,
      };
    case "resetForProject":
      void action.projectId;
      if (
        state.error === null &&
        state.errorNodeId === null &&
        state.cancellingRunIds.length === 0
      ) {
        return state;
      }
      return { ...state, error: null, errorNodeId: null, cancellingRunIds: [] };
  }
};
