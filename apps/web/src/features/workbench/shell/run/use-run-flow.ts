"use client";

import {
  tiffWindowIssue,
  type WindowSizes,
} from "../../execution/tiff-window-inputs";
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
import { selectedNodeAndAncestorIds } from "../../execution/execution-plan";
import type { NodeSecretStatusesByNode } from "../../execution/useNodeSecrets";
import type { CellCardSurfaceData } from "../../cell-canvas/cell-contracts";
import type { CanvasGraphGroup } from "../panels/steps/canvas-graphs";

import type { LargeRun } from "./LargeRunDialog";
import type { CanvasRunTarget } from "./run-launch-types";
import {
  outOfDateSteps,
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

type GraphMembers = Pick<CanvasGraphGroup, "title" | "nodeIds">;

export interface RunFlowInput {
  windowSizes?: WindowSizes;
  readonly activeGraph?: GraphMembers | null;
  readonly canvas?: {
    readonly definitionKey: string | null;
    readonly groups: readonly CanvasGraphGroup[];
  };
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

export interface RunPlan {
  readonly model: RunButtonModel;
  readonly preflight: RunPreflight;
  readonly largeRun: LargeRun | null;
}

interface GraphRunPlan extends RunPlan {
  readonly targetNodeIds: readonly string[];
}

export interface RunFlow extends RunPlan {
  cropErrors: ReadonlyMap<string, string>;
  /** null means the server's default scope. An empty graph must never send it. */
  readonly targetNodeIds: readonly string[] | null;
  /** The open Graph's steps, in canvas order. */
  readonly steps: readonly RunStepFacts[];
  /** The explicit whole-canvas action and unfiltered steps panel diagnostics. */
  readonly allRun: RunPlan;
  /** Resolve the exact graph clicked, even if another graph is active. */
  readonly planForGraph: (target: CanvasRunTarget) => GraphRunPlan | null;
  readonly keys: Readonly<Record<string, EngineKeyState>>;
  readonly states: Readonly<Record<string, RunInstanceFacts>>;
  /** The step working now in your Run, for the run strip. */
  readonly workingStep: string | null;
  /** The engines wired into a step. */
  readonly enginesOf: (nodeId: string) => { id: string; title: string }[];
}

/**
 * Everything the Run button, Before you run, the run strip and the commands
 * read, derived once per render from the session (§7.1).
 */
export function useRunFlow(input: RunFlowInput): RunFlow {
  const {
    activeGraph,
    windowSizes,
    canvas,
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
  const allCandidates = React.useMemo(
    () => outOfDateSteps(steps, states),
    [states, steps],
  );
  const allPreflight = React.useMemo(
    () =>
      runPreflight({
        windowSizes,
        nodes,
        edges,
        origins,
        candidates: allCandidates,
        keys,
      }),
    [allCandidates, edges, keys, nodes, windowSizes, origins],
  );
  const checkGraph = React.useCallback(
    (group: GraphMembers) => {
      const members = new Set(group.nodeIds);
      const targets = new Set(
        steps
          .filter((step) => !step.isEngine && members.has(step.id))
          .map((step) => step.id),
      );
      const graph = { title: group.title, targets };
      // The server also computes stale dependencies across a zone boundary.
      // Check them for blockers and cost, but only submit the graph's own steps.
      const ancestors = selectedNodeAndAncestorIds(nodes, edges, graph.targets);
      const targetNodeIds = [...graph.targets];
      const candidates = [
        ...targetNodeIds,
        ...allCandidates.filter(
          (id) => !graph.targets.has(id) && ancestors.has(id),
        ),
      ];
      const { blocked, ready } = runPreflight({
        windowSizes,
        nodes,
        edges,
        origins,
        candidates,
        keys,
      });
      const readyTargets = ready.filter((id) => graph.targets.has(id));
      // A partial run only needs to confirm batches upstream of ready targets.
      const readyDependencies = blocked.length
        ? selectedNodeAndAncestorIds(nodes, edges, new Set(readyTargets))
        : null;
      return {
        graph,
        preflight: { blocked, ready: readyTargets },
        costCandidates: readyDependencies
          ? candidates.filter((id) => readyDependencies.has(id))
          : candidates,
        targetNodeIds,
      };
    },
    [allCandidates, edges, keys, nodes, windowSizes, origins, steps],
  );
  const activeCheck = React.useMemo(
    () => (activeGraph ? checkGraph(activeGraph) : null),
    [activeGraph, checkGraph],
  );

  // Both scopes and the steps panel share these lookups during streamed runs.
  const nodeById = React.useMemo(
    () => new Map(nodes.map((node) => [node.id, node])),
    [nodes],
  );
  const cropErrors = React.useMemo(() => {
    const errors = new Map<string, string>();
    for (const node of nodes) {
      const issue = tiffWindowIssue(
        node,
        nodeById,
        edges,
        origins,
        windowSizes,
      );
      if (issue) errors.set(node.id, issue);
    }
    return errors;
  }, [edges, nodeById, nodes, origins, windowSizes]);
  const engines = React.useMemo(() => {
    const byStep = new Map<string, { id: string; title: string }[]>();
    for (const edge of edges) {
      if (edge.data?.enabled === false) continue;
      const source = nodeById.get(edge.source);
      if (!source || !isServiceProviderNode(source.data.spec)) continue;
      const list = byStep.get(edge.target) ?? [];
      list.push({ id: source.id, title: source.data.spec.title });
      byStep.set(edge.target, list);
    }
    return byStep;
  }, [edges, nodeById]);
  const enginesOf = React.useCallback(
    (nodeId: string) => engines.get(nodeId) ?? [],
    [engines],
  );

  const batches = React.useMemo(() => {
    const byStep = new Map<string, LargeRun>();
    const record = (id: string, count: number) => {
      const engine = engines.get(id)?.[0];
      if (engine && count >= LARGE_RUN_ITEMS) {
        byStep.set(id, { count, engine: engine.title });
      }
    };
    // Library drops are origins, not operator edges. A direct list binds a
    // single value while a mapped list schedules one call per item.
    for (const origin of origins) {
      if (origin.collection_mode === "map" && "item_refs" in origin.value) {
        record(origin.to_node, origin.value.item_refs.length);
      }
    }
    for (const edge of edges) {
      if (
        edge.data?.enabled === false ||
        edge.data?.collectionMode === "direct" ||
        byStep.has(edge.target) ||
        !engines.has(edge.target)
      )
        continue;
      const run = nodeById.get(edge.source)?.data.run;
      const output =
        run?.status === "succeeded"
          ? run.outputs.find((candidate) => candidate.port === edge.sourcePort)
          : undefined;
      if (output && "item_refs" in output.value) {
        record(edge.target, output.value.item_refs.length);
        continue;
      }
      const surface = surfaceById[edge.source];
      if (surface?.kind === "artifact")
        record(edge.target, surface.itemCount ?? 1);
    }
    return byStep;
  }, [edges, engines, nodeById, origins, surfaceById]);
  const largeRunFor = (ids: readonly string[]): LargeRun | null => {
    for (const id of ids) {
      const batch = batches.get(id);
      if (batch) return batch;
    }
    return null;
  };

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
  const shared = {
    steps,
    states,
    ownRun: progress ? { progress, stopping } : null,
    others,
    canStart,
    draft,
    // A draft has no instances yet: it is about to save, not up to date.
    saving: (draft || !canRunNow) && !running,
  };
  const allRun: RunPlan = {
    model: runButtonModel({ ...shared, preflight: allPreflight }),
    preflight: allPreflight,
    largeRun: largeRunFor(allPreflight.ready),
  };
  const graphPlan = ({
    graph,
    preflight,
    costCandidates,
    targetNodeIds,
  }: ReturnType<typeof checkGraph>): GraphRunPlan => ({
    model: runButtonModel({ ...shared, graph, preflight }),
    preflight,
    largeRun: largeRunFor(costCandidates),
    targetNodeIds,
  });
  const activePlan = activeCheck ? graphPlan(activeCheck) : null;
  const planForGraph = (target: CanvasRunTarget): GraphRunPlan | null => {
    if (!canvas || canvas.definitionKey !== target.definitionKey) return null;
    const current = canvas.groups.find((group) => group.id === target.groupId);
    if (!current || current.nodeIds.length !== target.nodeIds.length)
      return null;
    // A pending confirmation cannot be reused after a member was deleted,
    // replaced, or moved between groups. Frame ids can repeat in other definitions.
    const members = new Set(current.nodeIds);
    if (!target.nodeIds.every((id) => nodeById.has(id) && members.has(id)))
      return null;
    return current === activeGraph && activePlan
      ? activePlan
      : graphPlan(checkGraph(current));
  };
  const working = running
    ? steps.find(
        (step) =>
          states[step.id]?.state === "running" &&
          (progressSnapshot.length === 0 || progressSnapshot.includes(step.id)),
      )
    : undefined;
  return {
    cropErrors,
    ...(activePlan ?? allRun),
    targetNodeIds: activePlan?.targetNodeIds ?? null,
    planForGraph,
    steps,
    allRun,
    keys,
    states,
    workingStep: working?.title ?? null,
    enginesOf,
  };
}
