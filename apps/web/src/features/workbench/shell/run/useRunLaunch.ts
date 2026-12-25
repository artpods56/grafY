"use client";

import * as React from "react";

import { useEffectReducer } from "@/lib/state/use-effect-reducer";

import type { WorkflowNode } from "../../authoring/types";
import {
  INITIAL_RUN_LAUNCH_STATE,
  runLaunchReducer,
  type RunLaunchEffect,
  type RunLaunchState,
} from "./run-launch-reducer";
import type {
  AddKeyTarget,
  CanvasRunTarget,
  LargeRun,
} from "./run-launch-types";
import type {
  PreflightBlock,
  PreflightFix,
  RunPreflight,
} from "./run-preflight";

export interface RunLaunchKeyState {
  readonly kind: string;
  readonly secretName?: string;
}

interface LaunchPlan {
  /** Set when the plan is one whole Graph of the document. */
  readonly graphId?: string | null;
  readonly targetNodeIds?: readonly string[] | null;
  readonly model: { readonly enabled: boolean; readonly kind: string };
  readonly preflight: RunPreflight;
  readonly largeRun: LargeRun | null;
}

export interface UseRunLaunchInput extends LaunchPlan {
  readonly definitionKey: string | null;
  readonly nodes: readonly WorkflowNode[];
  readonly allRun?: LaunchPlan;
  readonly planForGraph?: (
    target: CanvasRunTarget,
  ) => (LaunchPlan & { readonly targetNodeIds: readonly string[] }) | null;
  readonly keys: Readonly<Record<string, RunLaunchKeyState | undefined>>;
  readonly compact: boolean;
  readonly closeDiscovery: () => void;
  readonly runAll: () => void;
  readonly runGraph: (graphId: string) => void;
  readonly runSelected: (nodeIds: readonly string[]) => void;
  readonly focusStep: (nodeId: string) => void;
  readonly pickEngine: (nodeId: string, portName?: string) => void;
}

export interface RunLaunchController {
  readonly state: RunLaunchState;
  readonly preflight: RunPreflight;
  readonly startRunFlow: () => void;
  readonly startRunAll: () => void;
  readonly startGraph: (target: CanvasRunTarget) => void;
  readonly runReady: () => void;
  readonly fixBlocker: (block: PreflightBlock, fix: PreflightFix) => void;
  readonly confirmLargeRun: () => void;
  readonly openAddKey: (engineNodeId: string, secretName?: string) => void;
  readonly dismiss: () => void;
}

function dialogPlan(
  input: UseRunLaunchInput,
  state: RunLaunchState,
): LaunchPlan | null {
  if (state.kind !== "preflight" && state.kind !== "confirmLargeRun")
    return input;
  if (state.graphTarget) return input.planForGraph?.(state.graphTarget) ?? null;
  return state.targetNodeIds ? input : (input.allRun ?? input);
}

function resolveAddKeyTarget(
  nodes: readonly WorkflowNode[],
  keys: Readonly<Record<string, RunLaunchKeyState | undefined>>,
  engineNodeId: string,
  secretName?: string,
): AddKeyTarget | null {
  const engineNode = nodes.find((node) => node.id === engineNodeId);
  if (!engineNode) return null;
  const key = keys[engineNodeId];
  const name =
    secretName ??
    (key && key.kind !== "configured"
      ? key.secretName
      : engineNode.data.spec.secret_inputs?.[0]?.name);
  if (!name) return null;
  return {
    engineNodeId,
    engineTitle: engineNode.data.spec.title,
    secretName: name,
    spec: engineNode.data.spec,
  };
}

/**
 * React adapter over `runLaunchReducer`: coordinates Before you run, the
 * large-run confirm, and Add key as one mutually-exclusive launch machine.
 */
export function useRunLaunch(input: UseRunLaunchInput): RunLaunchController {
  const liveRef = React.useRef(input);

  const runEffect = React.useCallback((effect: RunLaunchEffect) => {
    const live = liveRef.current;
    switch (effect.kind) {
      case "closeDiscovery":
        live.closeDiscovery();
        return;
      case "runAll":
        live.runAll();
        return;
      case "runGraph":
        live.runGraph(effect.graphId);
        return;
      case "runSelected":
        live.runSelected(effect.nodeIds);
        return;
      case "focusStep":
        live.focusStep(effect.nodeId);
        return;
      case "pickEngine":
        live.pickEngine(effect.nodeId, effect.port);
        return;
      default: {
        const unreachable: never = effect;
        return unreachable;
      }
    }
  }, []);

  const [state, dispatch] = useEffectReducer(
    runLaunchReducer,
    INITIAL_RUN_LAUNCH_STATE,
    runEffect,
    { flush: "sync" },
  );
  const visiblePlan = dialogPlan(input, state);
  React.useLayoutEffect(() => {
    const changed = liveRef.current.definitionKey !== input.definitionKey;
    liveRef.current = input;
    if (changed || !visiblePlan) dispatch({ kind: "dismiss" });
  });

  const start = React.useCallback(
    (plan: LaunchPlan, graphTarget?: CanvasRunTarget) => {
      const live = liveRef.current;
      dispatch({
        kind: "requestRun",
        graphTarget,
        graphId: plan.graphId ?? undefined,
        targetNodeIds: plan.targetNodeIds ?? undefined,
        enabled: plan.model.enabled,
        isRunKind: plan.model.kind === "run",
        hasBlockers: plan.preflight.blocked.length > 0,
        largeRun: plan.largeRun,
        compact: live.compact,
      });
    },
    [dispatch],
  );
  const startRunFlow = React.useCallback(() => start(liveRef.current), [start]);
  const startGraph = React.useCallback(
    (target: CanvasRunTarget) => {
      const plan = liveRef.current.planForGraph?.(target);
      if (plan) start(plan, target);
    },
    [start],
  );
  const startRunAll = React.useCallback(() => {
    const live = liveRef.current;
    if (live.allRun) start(live.allRun);
    else if (!live.targetNodeIds) start(live);
  }, [start]);

  const runReady = React.useCallback(() => {
    if (state.kind !== "preflight") return;
    const live = dialogPlan(liveRef.current, state);
    if (!live) return;
    dispatch({
      kind: "requestRunReady",
      graphTarget: state.graphTarget,
      graphId: live.graphId ?? undefined,
      targetNodeIds: live.targetNodeIds ?? undefined,
      readyNodeIds:
        live.model.enabled && live.model.kind === "run"
          ? live.preflight.ready
          : [],
      largeRun: live.largeRun,
    });
  }, [dispatch, state]);

  const fixBlocker = React.useCallback(
    (block: PreflightBlock, fix: PreflightFix) => {
      const live = liveRef.current;
      const resolvedAddKeyTarget =
        fix === "step.addKey" && block.engineNodeId
          ? resolveAddKeyTarget(
              live.nodes,
              live.keys,
              block.engineNodeId,
              block.secretName,
            )
          : null;
      dispatch({
        kind: "fixBlocker",
        block,
        fix,
        resolvedAddKeyTarget,
        compact: live.compact,
      });
    },
    [dispatch],
  );

  const confirmLargeRun = React.useCallback(() => {
    const live = dialogPlan(liveRef.current, state);
    if (state.kind !== "confirmLargeRun" || !live) return;
    const stillReady = state.readyNodeIds
      ? state.readyNodeIds.every((id) => live.preflight.ready.includes(id))
      : live.preflight.blocked.length === 0;
    dispatch({
      kind: "confirmLargeRun",
      graphTarget: state.graphTarget,
      graphId: live.graphId ?? undefined,
      targetNodeIds: live.targetNodeIds ?? undefined,
      canRun:
        live.model.enabled &&
        live.model.kind === "run" &&
        stillReady &&
        state.run.engine === live.largeRun?.engine &&
        state.run.count === live.largeRun.count,
    });
  }, [dispatch, state]);

  const openAddKey = React.useCallback(
    (engineNodeId: string, secretName?: string) => {
      const live = liveRef.current;
      const target = resolveAddKeyTarget(
        live.nodes,
        live.keys,
        engineNodeId,
        secretName,
      );
      if (!target) return;
      dispatch({ kind: "requestAddKey", target, compact: live.compact });
    },
    [dispatch],
  );

  const dismiss = React.useCallback(() => {
    dispatch({ kind: "dismiss" });
  }, [dispatch]);

  return {
    state,
    preflight: visiblePlan?.preflight ?? { blocked: [], ready: [] },
    startRunFlow,
    startRunAll,
    startGraph,
    runReady,
    fixBlocker,
    confirmLargeRun,
    openAddKey,
    dismiss,
  };
}
