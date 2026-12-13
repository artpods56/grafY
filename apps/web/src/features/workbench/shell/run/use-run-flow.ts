"use client";

import * as React from "react";

import type {
  ActiveRunSummary,
  SavedGraphNode,
  SavedGraphOrigin,
} from "@/lib/api";

import {
  isServiceProviderNode,
  type WorkflowEdge,
  type WorkflowNode,
} from "../../authoring/types";
import type { RoomInstanceState } from "../../collaboration";
import type { NodeSecretStatusesByNode } from "../../execution/useNodeSecrets";
import type { CellCardSurfaceData } from "../../cell-canvas/cell-contracts";

import type { LargeRun } from "./LargeRunDialog";
import {
  runButtonModel,
  runProgress,
  workingItems,
  type RunButtonModel,
  type RunInstanceFacts,
  type RunStepFacts,
} from "./run-button-model";
import {
  engineKeyStates,
  runPreflight,
  type EngineKeyState,
  type RunPreflight,
} from "./run-preflight";

/** A mapped step bound to an engine reads this many items or more: confirm first. */
export const LARGE_RUN_ITEMS = 50;

export interface RunFlowInput {
  readonly nodes: readonly WorkflowNode[];
  readonly edges: readonly WorkflowEdge[];
  readonly origins: readonly SavedGraphOrigin[];
  readonly savedNodes: readonly SavedGraphNode[] | null;
  readonly nodeSecretStatuses: NodeSecretStatusesByNode;
  readonly instanceStates: Readonly<Record<string, RoomInstanceState>>;
  readonly surfaceById: Readonly<Record<string, CellCardSurfaceData>>;
  readonly activeRuns: readonly ActiveRunSummary[];
  readonly ownRunId: string | null;
  readonly running: boolean;
  readonly stopping: boolean;
  readonly progressSnapshot: readonly string[];
  readonly canStart: boolean;
  readonly draft: boolean;
  readonly canRunNow: boolean;
  /** A step's item count on the open Graph, from its pinned items frame. */
  readonly itemsOf?: (
    nodeId: string,
  ) => { readonly done: number; readonly total: number } | null;
}

export interface RunFlow {
  readonly model: RunButtonModel;
  /** The open Graph's steps, in canvas order. */
  readonly steps: readonly RunStepFacts[];
  readonly preflight: RunPreflight;
  readonly keys: Readonly<Record<string, EngineKeyState>>;
  readonly states: Readonly<Record<string, RunInstanceFacts>>;
  /** The step working now in your Run, for the run strip. */
  readonly workingStep: string | null;
  /** A big batch among the out-of-date steps, if any. */
  readonly largeRun: LargeRun | null;
  /** The engines wired into a step. */
  readonly enginesOf: (nodeId: string) => { id: string; title: string }[];
}

/**
 * Everything the Run button, Before you run, the run strip and the commands
 * read, derived once per render from the session (§7.1).
 */
export function useRunFlow(input: RunFlowInput): RunFlow {
  const {
    nodes,
    edges,
    origins,
    savedNodes,
    nodeSecretStatuses,
    instanceStates,
    surfaceById,
    activeRuns,
    ownRunId,
    running,
    stopping,
    progressSnapshot,
    canStart,
    draft,
    canRunNow,
    itemsOf,
  } = input;

  const steps = React.useMemo<RunStepFacts[]>(
    () =>
      nodes.map((node) => ({
        id: node.id,
        title: node.data.spec.title,
        isEngine: isServiceProviderNode(node.data.spec),
      })),
    [nodes],
  );
  const states = React.useMemo(() => {
    const out: Record<string, RunInstanceFacts> = {};
    for (const [id, instance] of Object.entries(instanceStates)) {
      out[id] = {
        state: instance.state,
        lastResultFingerprint: instance.last_result_fingerprint,
        errorCode: instance.error_code ?? null,
      };
    }
    return out;
  }, [instanceStates]);
  const keys = React.useMemo(
    () => engineKeyStates(nodes, savedNodes, nodeSecretStatuses),
    [nodeSecretStatuses, nodes, savedNodes],
  );
  const candidates = React.useMemo(
    () =>
      steps
        .filter(
          (step) =>
            !step.isEngine &&
            (states[step.id]?.state === "stale" ||
              states[step.id]?.state === "failed"),
        )
        .map((step) => step.id),
    [states, steps],
  );
  const preflight = React.useMemo(
    () => runPreflight({ nodes, edges, origins, candidates, keys }),
    [candidates, edges, keys, nodes, origins],
  );

  const nodeById = React.useMemo(
    () => new Map(nodes.map((node) => [node.id, node])),
    [nodes],
  );
  const enginesOf = React.useCallback(
    (nodeId: string) =>
      edges.flatMap((edge) => {
        const source = nodeById.get(edge.source);
        return edge.target === nodeId &&
          edge.data?.enabled !== false &&
          source &&
          isServiceProviderNode(source.data.spec)
          ? [{ id: source.id, title: source.data.spec.title }]
          : [];
      }),
    [edges, nodeById],
  );

  const largeRun = ((): LargeRun | null => {
    for (const id of candidates) {
      const [engine] = enginesOf(id);
      if (!engine) continue;
      for (const edge of edges) {
        if (edge.target !== id || edge.data?.enabled === false) continue;
        const surface = surfaceById[edge.source];
        const count =
          surface?.kind === "artifact" ? (surface.itemCount ?? 1) : 0;
        if (count >= LARGE_RUN_ITEMS) return { count, engine: engine.title };
      }
    }
    return null;
  })();

  const others = React.useMemo(() => {
    const theirs = activeRuns.filter((run) => run.run_id !== ownRunId);
    if (theirs.length === 0) return null;
    const [first] = theirs;
    return {
      name: first?.starter?.display_name ?? null,
      count: theirs.reduce(
        (sum, run) => sum + Math.max(1, run.targets.length),
        0,
      ),
    };
  }, [activeRuns, ownRunId]);

  const progress = running
    ? runProgress(
        progressSnapshot,
        states,
        itemsOf ? workingItems(steps, states, progressSnapshot, itemsOf) : null,
      )
    : null;
  const model = runButtonModel({
    steps,
    states,
    preflight,
    ownRun: progress ? { progress, stopping } : null,
    others,
    canStart,
    draft,
    // A draft has no instances yet: it is about to save, not up to date.
    saving: (draft || !canRunNow) && !running,
  });
  const working = running
    ? steps.find(
        (step) =>
          states[step.id]?.state === "running" &&
          (progressSnapshot.length === 0 || progressSnapshot.includes(step.id)),
      )
    : undefined;
  return {
    model,
    steps,
    preflight,
    keys,
    states,
    workingStep: working?.title ?? null,
    largeRun,
    enginesOf,
  };
}
