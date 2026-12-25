import type { ExecEffect } from "@/lib/state/effect-reducer";

import type {
  AddKeyTarget,
  CanvasRunTarget,
  LargeRun,
} from "./run-launch-types";
import type { PreflightBlock, PreflightFix } from "./run-preflight";

interface LaunchScope {
  /** Explicit graph actions keep their own target as the selection changes. */
  readonly graphTarget?: CanvasRunTarget;
  /** The Graph the whole request is for, so the Run is recorded as that Graph's. */
  readonly graphId?: string;
  /** Omitted for the default canvas action. An explicit empty list never runs. */
  readonly targetNodeIds?: readonly string[];
}

/**
 * Which Run dialog is open (§7.1–7.4): Before you run, the large-run
 * confirm, or Add key. One at a time. Pure.
 */
export type RunLaunchState =
  | { readonly kind: "idle" }
  | ({ readonly kind: "preflight" } & LaunchScope)
  | ({
      readonly kind: "confirmLargeRun";
      readonly run: LargeRun;
      readonly readyNodeIds?: readonly string[];
    } & LaunchScope)
  | { readonly kind: "addKey"; readonly target: AddKeyTarget };

export const INITIAL_RUN_LAUNCH_STATE: RunLaunchState = { kind: "idle" };

export type RunLaunchAction =
  | ({
      readonly kind: "requestRun";
      readonly enabled: boolean;
      readonly isRunKind: boolean;
      readonly hasBlockers: boolean;
      readonly largeRun: LargeRun | null;
      readonly compact: boolean;
    } & LaunchScope)
  | ({
      readonly kind: "requestRunReady";
      readonly readyNodeIds: readonly string[];
      readonly largeRun?: LargeRun | null;
    } & LaunchScope)
  | {
      readonly kind: "fixBlocker";
      readonly block: PreflightBlock;
      readonly fix: PreflightFix;
      readonly resolvedAddKeyTarget: AddKeyTarget | null;
      readonly compact: boolean;
    }
  | ({
      readonly kind: "confirmLargeRun";
      readonly canRun: boolean;
    } & LaunchScope)
  | {
      readonly kind: "requestAddKey";
      readonly target: AddKeyTarget;
      readonly compact: boolean;
    }
  | { readonly kind: "dismiss" };

export type RunLaunchEffect =
  | { readonly kind: "closeDiscovery" }
  | { readonly kind: "runAll" }
  | { readonly kind: "runGraph"; readonly graphId: string }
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
    case "requestRun":
      return requestRun(state, action, exec);
    case "requestRunReady":
      return requestRunReady(state, action, exec);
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

function sameScope(previous: LaunchScope, current: LaunchScope): boolean {
  if (
    previous.graphTarget?.definitionKey !==
      current.graphTarget?.definitionKey ||
    previous.graphTarget?.groupId !== current.graphTarget?.groupId ||
    previous.graphId !== current.graphId
  )
    return false;
  const targets = previous.targetNodeIds;
  const live = current.targetNodeIds;
  if (!targets || !live) return targets === live;
  return (
    targets.length === live.length && targets.every((id, i) => live[i] === id)
  );
}

function launch(
  { graphId, targetNodeIds }: LaunchScope,
  exec: ExecEffect<RunLaunchEffect>,
): void {
  if (targetNodeIds?.length === 0) return;
  if (graphId) exec({ kind: "runGraph", graphId });
  else if (!targetNodeIds) exec({ kind: "runAll" });
  else launchSteps(targetNodeIds, exec);
}

/** The ready part of a request is named steps, never a whole Graph. */
function launchSteps(
  nodeIds: readonly string[],
  exec: ExecEffect<RunLaunchEffect>,
): void {
  if (nodeIds.length) exec({ kind: "runSelected", nodeIds: [...nodeIds] });
}

function requestRun(
  state: RunLaunchState,
  action: Extract<RunLaunchAction, { kind: "requestRun" }>,
  exec: ExecEffect<RunLaunchEffect>,
): RunLaunchState {
  const { graphTarget, graphId, targetNodeIds } = action;
  if (!action.enabled || !action.isRunKind || targetNodeIds?.length === 0)
    return state;
  // A Run shortcut must not replace a pending approval or its ready subset.
  if (
    state.kind === "confirmLargeRun" ||
    (state.kind === "preflight" && !sameScope(state, action))
  )
    return state;
  if (action.hasBlockers) {
    closeDiscoveryOnCompact(action.compact, exec);
    return { kind: "preflight", graphTarget, graphId, targetNodeIds };
  }
  if (action.largeRun !== null) {
    closeDiscoveryOnCompact(action.compact, exec);
    return {
      kind: "confirmLargeRun",
      run: action.largeRun,
      graphTarget,
      graphId,
      targetNodeIds,
    };
  }
  launch(action, exec);
  return state.kind === "idle" ? state : INITIAL_RUN_LAUNCH_STATE;
}

function requestRunReady(
  state: RunLaunchState,
  action: Extract<RunLaunchAction, { kind: "requestRunReady" }>,
  exec: ExecEffect<RunLaunchEffect>,
): RunLaunchState {
  if (state.kind !== "preflight") return state;
  if (!sameScope(state, action)) {
    return INITIAL_RUN_LAUNCH_STATE;
  }
  const { targetNodeIds, readyNodeIds, largeRun } = action;
  if (largeRun && readyNodeIds.length > 0) {
    return {
      kind: "confirmLargeRun",
      run: largeRun,
      graphTarget: state.graphTarget,
      graphId: state.graphId,
      targetNodeIds,
      readyNodeIds,
    };
  }
  launchSteps(readyNodeIds, exec);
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
  if (action.canRun && sameScope(state, action)) {
    if (state.readyNodeIds) launchSteps(state.readyNodeIds, exec);
    else launch(state, exec);
  }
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
