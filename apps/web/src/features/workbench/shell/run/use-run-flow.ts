"use client";

import {
  tiffWindowIssue,
  type WindowSizes,
} from "../../execution/tiff-window-inputs";
import * as React from "react";

import { t } from "@/lib/i18n";
import type { ActiveRunSummary, CanvasNode, CanvasOrigin } from "@/lib/api";

import {
  isServiceProviderNode,
  type WorkflowEdge,
  type WorkflowNode,
} from "../../authoring/types";
import type { RoomInstanceState } from "../../collaboration";
import { selectedNodeAndAncestorIds } from "../../execution/execution-plan";
import type { OwnRunState } from "../../execution/useRunExecution";
import type { NodeSecretStatusesByNode } from "../../execution/useNodeSecrets";
import type { ItemsOf } from "../../cell-canvas/use-node-progress";
import type { CellCardSurfaceData } from "../../cell-canvas/cell-contracts";
import type { CanvasGraphGroup } from "../panels/steps/canvas-graphs";

import type { LargeRun } from "./LargeRunDialog";
import type { CanvasRunTarget } from "./run-launch-types";
import {
  outOfDateSteps,
  ownRunForTargets,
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

type GraphMembers = Pick<CanvasGraphGroup, "id" | "kind" | "title" | "nodeIds">;

export interface RunFlowInput {
  windowSizes?: WindowSizes;
  readonly activeGraph?: GraphMembers | null;
  readonly canvas?: {
    readonly definitionKey: string | null;
    readonly groups: readonly CanvasGraphGroup[];
  };
  readonly nodes: readonly WorkflowNode[];
  readonly edges: readonly WorkflowEdge[];
  readonly origins: readonly CanvasOrigin[];
  readonly savedNodes: readonly CanvasNode[] | null;
  readonly nodeSecretStatuses: NodeSecretStatusesByNode;
  readonly instanceStates: Readonly<Record<string, RoomInstanceState>>;
  readonly surfaceById: Readonly<Record<string, CellCardSurfaceData>>;
  readonly activeRuns: readonly ActiveRunSummary[];
  readonly ownRuns: readonly OwnRunState[];
  readonly ownRunsOnOpenGraph: readonly OwnRunState[];
  readonly stoppingRunIds: ReadonlySet<string>;
  readonly canStart: boolean;
  readonly draft: boolean;
  readonly canRunNow: boolean;
}

export interface RunPlan {
  readonly model: RunButtonModel;
  readonly preflight: RunPreflight;
  readonly largeRun: LargeRun | null;
}

interface GraphRunPlan extends RunPlan {
  /** The Graph these steps are; null for a group the canvas only works out. */
  readonly graphId: string | null;
  readonly targetNodeIds: readonly string[];
}

export interface RunActivityModel extends RunButtonModel {
  readonly withItems?: (itemsOf: ItemsOf) => RunButtonModel;
}

export interface RunFlow extends RunPlan {
  /** Project activity is independent of the selected launch scope. */
  readonly activity: RunActivityModel;
  cropErrors: ReadonlyMap<string, string>;
  readonly graphId: string | null;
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
    ownRuns,
    ownRunsOnOpenGraph,
    stoppingRunIds,
    canStart,
    draft,
    canRunNow,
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
        graphId: group.kind === "named" ? group.id : null,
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

  const displayed = ownRunsOnOpenGraph.at(-1);
  const others = React.useMemo(() => {
    const ids = new Set(activeRuns.map((run) => run.run_id));
    for (const run of ownRuns) ids.add(run.runId);
    if (displayed) ids.delete(displayed.runId);
    if (!ids.size) return null;
    const peer =
      ids.size === 1 && ownRuns.length === 0
        ? activeRuns.find((run) => ids.has(run.run_id))
        : undefined;
    return {
      count: ids.size,
      starter: peer?.starter?.display_name ?? undefined,
      steps: peer?.targets.length,
    };
  }, [activeRuns, displayed, ownRuns]);

  const activityFor = (
    run: OwnRunState,
    targetName?: string,
    itemsOf?: ItemsOf,
  ) => {
    const snapshot = run.progressSnapshot;
    const items =
      snapshot.length && itemsOf
        ? workingItems(steps, states, snapshot, itemsOf)
        : null;
    return {
      runId: run.runId,
      stopping: stoppingRunIds.has(run.runId),
      progress: runProgress(snapshot, states, items),
      targetName,
    };
  };
  const shared = {
    steps,
    states,
    ownRun: null,
    others,
    canStart,
    draft,
    saving: draft || !canRunNow,
  };
  const allRun: RunPlan = {
    model: runButtonModel({ ...shared, preflight: allPreflight }),
    preflight: allPreflight,
    largeRun: largeRunFor(allPreflight.ready),
  };
  const graphPlan = ({
    graph,
    graphId,
    preflight,
    costCandidates,
    targetNodeIds,
  }: ReturnType<typeof checkGraph>): GraphRunPlan => {
    const match = ownRunForTargets(ownRunsOnOpenGraph, graph.targets, graphId);
    return {
      graphId,
      model: runButtonModel({
        ...shared,
        graph,
        preflight,
        ownRun: match ? activityFor(match, graph.title) : null,
      }),
      preflight,
      largeRun: largeRunFor(costCandidates),
      targetNodeIds,
    };
  };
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
  const working = steps.find(
    (step) =>
      states[step.id]?.state === "running" &&
      displayed?.progressSnapshot.includes(step.id),
  );
  const targetName = (run: OwnRunState) => {
    if (run.scope === "all") {
      const graph = canvas?.groups.find(
        (group) => group.kind === "named" && group.id === run.scopeGraphId,
      );
      return graph?.title ?? t("run.active.all");
    }
    const first = run.targets[0];
    if (!first) return working?.title;
    if (run.targets.length === 1)
      return nodeById.get(first.node_id)?.data.spec.title;
    const group = canvas?.groups.find(
      (group) =>
        group.kind === "named" &&
        run.targets.every((target) => group.nodeIds.includes(target.node_id)),
    );
    return (
      group?.title ??
      working?.title ??
      nodeById.get(first.node_id)?.data.spec.title
    );
  };
  const activity = (itemsOf?: ItemsOf) =>
    displayed
      ? runButtonModel({
          ...shared,
          preflight: null,
          ownRun: activityFor(displayed, targetName(displayed), itemsOf),
        })
      : allRun.model;
  return {
    activity: displayed ? { ...activity(), withItems: activity } : allRun.model,
    cropErrors,
    ...(activePlan ?? allRun),
    graphId: activePlan?.graphId ?? null,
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
