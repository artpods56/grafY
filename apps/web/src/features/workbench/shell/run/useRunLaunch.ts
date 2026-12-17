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
import type { AddKeyTarget, LargeRun } from "./run-launch-types";
import type { PreflightBlock, PreflightFix } from "./run-preflight";

export interface RunLaunchKeyState {
  readonly kind: string;
  readonly secretName?: string;
}

export interface UseRunLaunchInput {
  readonly nodes: readonly WorkflowNode[];
  readonly keys: Readonly<Record<string, RunLaunchKeyState | undefined>>;
  readonly model: { readonly enabled: boolean; readonly kind: string };
  readonly preflight: {
    readonly blocked: readonly PreflightBlock[];
    readonly ready: readonly string[];
  };
  readonly largeRun: LargeRun | null;
  readonly compact: boolean;
  readonly closeDiscovery: () => void;
  readonly runAll: () => void;
  readonly runSelected: (nodeIds: readonly string[]) => void;
  readonly focusStep: (nodeId: string) => void;
  readonly pickEngine: (nodeId: string, portName?: string) => void;
}

export interface RunLaunchController {
  readonly state: RunLaunchState;
  readonly startRunFlow: () => void;
  readonly runReady: () => void;
  readonly fixBlocker: (block: PreflightBlock, fix: PreflightFix) => void;
  readonly confirmLargeRun: () => void;
  readonly openAddKey: (engineNodeId: string, secretName?: string) => void;
  readonly dismiss: () => void;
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
  React.useLayoutEffect(() => {
    liveRef.current = input;
  });

  const runEffect = React.useCallback((effect: RunLaunchEffect) => {
    const live = liveRef.current;
    switch (effect.kind) {
      case "closeDiscovery":
        live.closeDiscovery();
        return;
      case "runAll":
        live.runAll();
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

  const startRunFlow = React.useCallback(() => {
    const live = liveRef.current;
    dispatch({
      kind: "requestRunAll",
      enabled: live.model.enabled,
      isRunKind: live.model.kind === "run",
      hasBlockers: live.preflight.blocked.length > 0,
      largeRun: live.largeRun,
      compact: live.compact,
    });
  }, [dispatch]);

  const runReady = React.useCallback(() => {
    dispatch({
      kind: "requestRunReady",
      readyNodeIds: liveRef.current.preflight.ready,
    });
  }, [dispatch]);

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
    const live = liveRef.current;
    dispatch({
      kind: "confirmLargeRun",
      canRun: live.model.enabled && live.model.kind === "run",
    });
  }, [dispatch]);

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
    startRunFlow,
    runReady,
    fixBlocker,
    confirmLargeRun,
    openAddKey,
    dismiss,
  };
}
