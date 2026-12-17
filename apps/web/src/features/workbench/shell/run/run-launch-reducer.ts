import type { ExecEffect } from "@/lib/state/effect-reducer";

import type { AddKeyTarget, LargeRun } from "./run-launch-types";
import type { PreflightBlock, PreflightFix } from "./run-preflight";

/**
 * Which Run dialog is open (§7.1–7.4): Before you run, the large-run
 * confirm, or Add key. One at a time. Pure.
 */
export type RunLaunchState =
  | { readonly kind: "idle" }
  | { readonly kind: "preflight" }
  | { readonly kind: "confirmLargeRun"; readonly run: LargeRun }
  | { readonly kind: "addKey"; readonly target: AddKeyTarget };

export const INITIAL_RUN_LAUNCH_STATE: RunLaunchState = { kind: "idle" };

export type RunLaunchAction =
  | {
      readonly kind: "requestRunAll";
      readonly enabled: boolean;
      readonly isRunKind: boolean;
      readonly hasBlockers: boolean;
      readonly largeRun: LargeRun | null;
      readonly compact: boolean;
    }
  | {
      readonly kind: "requestRunReady";
      readonly readyNodeIds: readonly string[];
    }
  | {
      readonly kind: "fixBlocker";
      readonly block: PreflightBlock;
      readonly fix: PreflightFix;
      readonly resolvedAddKeyTarget: AddKeyTarget | null;
      readonly compact: boolean;
    }
  | {
      readonly kind: "confirmLargeRun";
      readonly canRun: boolean;
    }
  | {
      readonly kind: "requestAddKey";
      readonly target: AddKeyTarget;
      readonly compact: boolean;
    }
  | { readonly kind: "dismiss" };

export type RunLaunchEffect =
  | { readonly kind: "closeDiscovery" }
  | { readonly kind: "runAll" }
  | { readonly kind: "runSelected"; readonly nodeIds: readonly string[] }
  | { readonly kind: "focusStep"; readonly nodeId: string }
  | {
      readonly kind: "pickEngine";
      readonly nodeId: string;
      readonly port?: string;
    };

export function runLaunchReducer(
  state: RunLaunchState,
  action: RunLaunchAction,
  exec: ExecEffect<RunLaunchEffect>,
): RunLaunchState {
  switch (action.kind) {
    case "requestRunAll":
      return requestRunAll(state, action, exec);
    case "requestRunReady":
      return requestRunReady(action, exec);
    case "fixBlocker":
      return fixBlocker(action, exec);
    case "confirmLargeRun":
      return confirmLargeRun(state, action, exec);
    case "requestAddKey":
      closeDiscoveryOnCompact(action.compact, exec);
      return { kind: "addKey", target: action.target };
    case "dismiss":
      return state.kind === "idle" ? state : INITIAL_RUN_LAUNCH_STATE;
    default: {
      const unreachable: never = action;
      return unreachable;
    }
  }
}

function requestRunAll(
  state: RunLaunchState,
  action: Extract<RunLaunchAction, { kind: "requestRunAll" }>,
  exec: ExecEffect<RunLaunchEffect>,
): RunLaunchState {
  if (!action.enabled || !action.isRunKind) return state;
  if (action.hasBlockers) {
    closeDiscoveryOnCompact(action.compact, exec);
    return { kind: "preflight" };
  }
  if (action.largeRun !== null) {
    closeDiscoveryOnCompact(action.compact, exec);
    return { kind: "confirmLargeRun", run: action.largeRun };
  }
  exec({ kind: "runAll" });
  return state.kind === "idle" ? state : INITIAL_RUN_LAUNCH_STATE;
}

function requestRunReady(
  action: Extract<RunLaunchAction, { kind: "requestRunReady" }>,
  exec: ExecEffect<RunLaunchEffect>,
): RunLaunchState {
  if (action.readyNodeIds.length > 0) {
    exec({ kind: "runSelected", nodeIds: [...action.readyNodeIds] });
  }
  return INITIAL_RUN_LAUNCH_STATE;
}

function fixBlocker(
  action: Extract<RunLaunchAction, { kind: "fixBlocker" }>,
  exec: ExecEffect<RunLaunchEffect>,
): RunLaunchState {
  if (action.fix === "step.addKey" && action.block.engineNodeId) {
    const target = action.resolvedAddKeyTarget;
    if (!target) return INITIAL_RUN_LAUNCH_STATE;
    closeDiscoveryOnCompact(action.compact, exec);
    return { kind: "addKey", target };
  }
  if (action.fix === "step.pickEngine") {
    exec(pickEngineEffect(action.block));
    return INITIAL_RUN_LAUNCH_STATE;
  }
  exec({ kind: "focusStep", nodeId: action.block.nodeId });
  return INITIAL_RUN_LAUNCH_STATE;
}

function confirmLargeRun(
  state: RunLaunchState,
  action: Extract<RunLaunchAction, { kind: "confirmLargeRun" }>,
  exec: ExecEffect<RunLaunchEffect>,
): RunLaunchState {
  if (state.kind !== "confirmLargeRun") return state;
  if (action.canRun) exec({ kind: "runAll" });
  return INITIAL_RUN_LAUNCH_STATE;
}

function closeDiscoveryOnCompact(
  compact: boolean,
  exec: ExecEffect<RunLaunchEffect>,
): void {
  if (!compact) return;
  exec({ kind: "closeDiscovery" });
}

function pickEngineEffect(block: PreflightBlock): RunLaunchEffect {
  if (!block.portName) {
    return { kind: "pickEngine", nodeId: block.nodeId };
  }
  return { kind: "pickEngine", nodeId: block.nodeId, port: block.portName };
}
