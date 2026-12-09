"use client";

import * as React from "react";
import type { Toast } from "@base-ui/react/toast";
import type { useSWRConfig } from "swr";

import { saveArtifactToLibrary, type SavedGraphOrigin } from "@/lib/api";
import { formatDate, t } from "@/lib/i18n";

import type { ArtifactCardValue } from "../../../artifacts/artifact-card";
import type { ArtifactViewerNode } from "../../../artifacts/artifact-viewer";
import type { GraphCommand } from "../../../authoring/graph-document";
import {
  GRAPH_INPUT_OPERATOR_ID,
  GRAPH_OUTPUT_OPERATOR_ID,
  isProjectGraphCallSpec,
} from "../../../authoring/project-graphs";
import {
  isServiceProviderNode,
  type WorkflowEdge,
  type WorkflowNode,
} from "../../../authoring/types";
import type { RoomInstanceState } from "../../../collaboration";
import type { CommandId } from "../../commands/registry";
import type { EngineKeyState, PreflightBlock } from "../../run/run-preflight";
import type { StepsPanelContext } from "../panel-module";

import {
  planUseCorrected,
  rawPortReads,
  type CorrectionsDocument,
} from "../../review/corrections-commands";
import { createUuid } from "../../../authoring/uuid";
import { planRemoveFromList, removeFromListConfirm } from "./remove-from-list";
import {
  engineHost,
  stepsModel,
  type StepNodeKind,
  type StepsModelNode,
  type StepsModelState,
} from "./steps-model";

type ToastManager = ReturnType<typeof Toast.createToastManager>;
type MutateCache = ReturnType<typeof useSWRConfig>["mutate"];

export interface StepsPanelInput {
  readonly workspaceId: string;
  readonly nodes: readonly WorkflowNode[];
  readonly edges: readonly WorkflowEdge[];
  readonly origins: readonly SavedGraphOrigin[];
  readonly artifactCards: readonly ArtifactViewerNode[];
  readonly instanceStates: Readonly<Record<string, RoomInstanceState>>;
  readonly statesLoaded: boolean;
  readonly keys: Readonly<Record<string, EngineKeyState>>;
  readonly blocked: readonly PreflightBlock[];
  readonly itemsOf: (
    nodeId: string,
  ) => { readonly done: number; readonly total: number } | null;
  readonly graphNames: Readonly<Record<string, string>>;
  readonly canEdit: boolean;
  readonly canStart: boolean;
  readonly canSave: boolean;
  readonly toastManager: ToastManager;
  readonly mutateCache: MutateCache;
  readonly showStep: (nodeId: string) => void;
  readonly openAddKey: (engineNodeId: string) => void;
  readonly pickEngineFor: (nodeId: string) => void;
  readonly runSteps: (nodeIds: string[]) => void;
  readonly openLarge: (nodeId: string) => void;
  readonly showRuns: () => void;
  readonly openCall: (nodeId: string, graphId: string) => void;
  readonly placeOutput: (nodeId: string, port: string) => void;
  readonly canReview?: StepsPanelContext["canReview"];
  readonly reviewOutput?: StepsPanelContext["onReviewOutput"];
  /** Whether a step is a decision queue, and what opens it in the Stage. */
  readonly canReviewDecisions?: StepsPanelContext["canReviewDecisions"];
  readonly reviewDecisions?: StepsPanelContext["onReviewDecisions"];
  readonly updateArtifactCardRefs: (
    cardId: string,
    value: ArtifactCardValue | null,
  ) => void;
  readonly applyAuthoringCommands: (commands: readonly GraphCommand[]) => void;
  readonly runCommand: (id: CommandId) => void;
  /** The open Graph as the document holds it (Corrections steps, §8.3). */
  readonly document?: CorrectionsDocument;
}

function nodeKind(node: WorkflowNode): StepNodeKind {
  const spec = node.data.spec;
  if (isServiceProviderNode(spec)) return "engine";
  if (spec.operator_id === GRAPH_INPUT_OPERATOR_ID) return "input";
  if (spec.operator_id === GRAPH_OUTPUT_OPERATOR_ID) return "output";
  if (isProjectGraphCallSpec(spec)) return "call";
  return "step";
}

/**
 * The Steps panel's context, derived from the session (§7.5 Data): the pure
 * model over the nodes, edges and instance states, and the row actions bound
 * to the Workbench's own handlers.
 */
export function useStepsPanel(input: StepsPanelInput): StepsPanelContext {
  const {
    workspaceId,
    nodes,
    edges,
    origins,
    artifactCards,
    instanceStates,
    statesLoaded,
    keys,
    blocked,
    itemsOf,
    graphNames,
  } = input;

  const modelNodes = React.useMemo<StepsModelNode[]>(
    () =>
      nodes.map((node) => {
        const kind = nodeKind(node);
        const spec = node.data.spec;
        return {
          id: node.id,
          title: spec.title,
          operatorId: spec.operator_id,
          kind,
          position: node.position,
          ...(kind === "call"
            ? {
                calleeGraphId: spec.operator_id,
                calleeName: graphNames[spec.operator_id] ?? spec.title,
              }
            : {}),
          ...(kind === "engine"
            ? {
                host: engineHost(
                  node.data.config as Readonly<Record<string, unknown>>,
                ),
              }
            : {}),
          inputTitles: Object.fromEntries(
            spec.inputs.map((port) => [port.name, port.title ?? port.name]),
          ),
        };
      }),
    [graphNames, nodes],
  );
  const modelEdges = React.useMemo(
    () =>
      edges.map((edge) => ({
        source: edge.source,
        target: edge.target,
        enabled: edge.data?.enabled !== false,
      })),
    [edges],
  );
  const states = React.useMemo(() => {
    if (!statesLoaded) return null;
    const out: Record<string, StepsModelState> = {};
    for (const [id, state] of Object.entries(instanceStates)) {
      out[id] = {
        state: state.state,
        lastResultFingerprint: state.last_result_fingerprint,
        errorCode: state.error_code ?? null,
        errorDetail: state.error_detail ?? null,
        error: state.error,
      };
    }
    return out;
  }, [instanceStates, statesLoaded]);

  const cards = React.useMemo(
    () =>
      artifactCards.map((card) => ({
        id: card.id,
        artifactRef: card.data.artifactRef ?? null,
      })),
    [artifactCards],
  );
  const operatorOf = React.useCallback(
    (nodeId: string) =>
      nodes.find((node) => node.id === nodeId)?.data.spec.operator_id ?? "",
    [nodes],
  );
  const planRemove = React.useCallback(
    (nodeId: string, itemIndex: number) =>
      planRemoveFromList({
        nodeId,
        operatorId: operatorOf(nodeId),
        itemIndex,
        origins,
        cards,
      }),
    [cards, operatorOf, origins],
  );

  const document = input.document;
  const rawReads = React.useMemo(
    () => (document ? rawPortReads(document) : []),
    [document],
  );
  const model = React.useMemo(
    () =>
      stepsModel({
        rawPortReads: rawReads,
        nodes: modelNodes,
        edges: modelEdges,
        states,
        keys,
        blocked,
        itemsOf,
        canRemoveItem: (nodeId, index) => planRemove(nodeId, index) !== null,
      }),
    [
      blocked,
      itemsOf,
      keys,
      modelEdges,
      modelNodes,
      planRemove,
      rawReads,
      states,
    ],
  );

  const titleOf = (nodeId: string) =>
    nodes.find((node) => node.id === nodeId)?.data.spec.title ?? "";
  const outputTitleOf = (nodeId: string, port: string) => {
    const spec = nodes.find((node) => node.id === nodeId)?.data.spec;
    const found = spec?.outputs.find((candidate) => candidate.name === port);
    return found?.title ?? port;
  };

  return {
    model,
    canEdit: input.canEdit,
    canStart: input.canStart,
    outputTitleOf,
    onShowStep: input.showStep,
    onAttention: (item) => {
      switch (item.action) {
        case "step.addKey":
        case "step.checkKey":
          if (item.engineNodeId) input.openAddKey(item.engineNodeId);
          return;
        case "step.pickEngine":
          input.pickEngineFor(item.nodeId);
          return;
        case "run.retryFailed":
        case "run.tryAgain":
          input.runSteps([item.nodeId]);
          return;
        case "steps.useCorrected": {
          // One batch: the edge reads the Corrections output instead (§8.3).
          const read = rawReads.find((found) => found.edgeId === item.edgeId);
          if (!input.canEdit || !document || !read) return;
          input.applyAuthoringCommands(
            planUseCorrected(document, read, `edge-${createUuid()}`),
          );
          return;
        }
        default:
          input.showStep(item.nodeId);
      }
    },
    onRunStep: (nodeId) => input.runSteps([nodeId]),
    onOpenLarge: input.openLarge,
    onPickEngine: input.pickEngineFor,
    onAddKey: input.openAddKey,
    onRetryFailed: (nodeId) => input.runSteps([nodeId]),
    onShowRuns: input.showRuns,
    onOpenCall: input.openCall,
    removeConfirm: (nodeId, itemIndex) => {
      const plan = planRemove(nodeId, itemIndex);
      return plan ? removeFromListConfirm(plan, titleOf(nodeId)) : null;
    },
    onRemoveFromList: (nodeId, itemIndex) => {
      if (!input.canEdit) return;
      const plan = planRemove(nodeId, itemIndex);
      if (!plan) return;
      // The card and the origin it feeds change together: the card command
      // rewrites every origin the card carries in the same step.
      if (plan.cardId)
        input.updateArtifactCardRefs(plan.cardId, plan.cardValue);
      else input.applyAuthoringCommands(plan.originCommands);
      input.toastManager.add({
        title: t("steps.remove.done", { page: plan.page }),
        type: "success",
      });
    },
    onPlaceOutput: input.placeOutput,
    canReview: input.canReview,
    onReviewOutput: input.reviewOutput,
    canReviewDecisions: input.canReviewDecisions,
    onReviewDecisions: input.reviewDecisions,
    onSaveOutput: (nodeId, output) => {
      if (!input.canSave || !output.single) return;
      const name = Array.from(
        t("library.outputName", {
          step: titleOf(nodeId),
          output: outputTitleOf(nodeId, output.port),
          date: formatDate(new Date()),
        }),
      )
        .slice(0, 160)
        .join("");
      const artifactId = output.single.artifact_id;
      void saveArtifactToLibrary(workspaceId, { artifact_id: artifactId, name })
        .then((item) => {
          void input.mutateCache(["library-tree", workspaceId]);
          input.toastManager.add({
            title: t("notice.savedToLibrary"),
            description: item.name,
            type: "success",
          });
        })
        .catch((error: unknown) => {
          input.toastManager.add({
            title: t("notice.saveToLibraryFailed"),
            description: error instanceof Error ? error.message : undefined,
            type: "error",
            priority: "high",
          });
        });
    },
    onAddStep: () => input.runCommand("canvas.addStep"),
    onAddFiles: () => input.runCommand("canvas.addFiles"),
  };
}
