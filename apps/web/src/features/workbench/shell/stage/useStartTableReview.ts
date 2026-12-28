"use client";

/**
 * The workflow behind "Review decisions" on a Stage pane: insert one
 * `table.apply_decisions` step inline behind the pane's table (or card),
 * suggest its column config from the table schema, and open the queue in the
 * Stage beside the graph's companion map.
 *
 * The pure resolution lives in `start-table-review-model.ts`; this hook owns
 * the in-flight tracking. One operation runs at a time (concurrent clicks are
 * ignored), and a completion that lands after the workspace, project or graph
 * changed — or after editing was lost — is discarded instead of mutating the
 * graph that is open now.
 */

import * as React from "react";

import {
  type ArtifactRef,
  type NodeRegistry,
  type NodeSpec,
  type CanvasNode,
} from "@/lib/api";
import { getInstanceResult } from "@/lib/api/runs";
import { getArtifactTableSchema } from "@/lib/api/artifacts";

import { loadReviewSample } from "../../config-ui/review-sample";
import type { GraphCommand } from "../../authoring/graph-document";
import type { WorkflowEdge, WorkflowNode } from "../../authoring/types";
import { createUuid } from "../../authoring/uuid";
import type {
  ArtifactCardEdge,
  ArtifactCardNode,
} from "../../artifacts/card-presentation";
import type { WorkbenchToastManager } from "../notices/NoticeHost";
import {
  buildTableReviewInsertPlan,
  resolveSuggestedDecisionConfig,
  resolveTableReviewAnchor,
  sameTableReviewScope,
  tableReviewHints,
} from "./start-table-review-model";
import { TABLE_APPLY_DECISIONS_OPERATOR_ID } from "./stage-sources";
import type { PaneSource } from "./stage-types";

export interface UseStartTableReviewInput {
  readonly workspaceId: string;
  readonly projectId: string | null;
  readonly openGraphId: string | null;
  readonly canEditProject: boolean;
  readonly localAuthoringEnabled: boolean;
  readonly nodes: readonly WorkflowNode[];
  readonly edges: readonly WorkflowEdge[];
  readonly cardLayer: {
    readonly nodes: readonly ArtifactCardNode[];
    readonly edges: readonly ArtifactCardEdge[];
  };
  readonly registry: NodeRegistry | null;
  /** A map pane already open in the Stage, preferred as the queue's companion. */
  readonly openMapPaneInStage: PaneSource | null;
  /** `canvas.newStepBeside`: place the step's node beside the anchor, uncommitted. */
  readonly newStepBeside: (
    spec: NodeSpec,
    besideNodeId: string,
    bindings: Readonly<Record<string, { id: string; schema_version: number }>>,
  ) => CanvasNode | null;
  readonly applyAuthoringCommands: (commands: readonly GraphCommand[]) => void;
  readonly toastManager: WorkbenchToastManager;
  readonly openStageDecisionQueue: (
    nodeId: string,
    companionSource?: PaneSource | null,
    withCandidates?: boolean,
  ) => void;
  /** Clears the empty-review marker (`setEmptyReviewGraph(null)`). */
  readonly clearEmptyReview: () => void;
  readonly createId?: () => string;
}

export interface StartTableReviewController {
  /** True while a start attempt is in flight; concurrent calls are ignored. */
  readonly starting: boolean;
  readonly startTableReview: (
    source: PaneSource,
    artifact: ArtifactRef,
  ) => void;
}

async function loadCandidateSchema(
  workspaceId: string,
  projectId: string,
  graphId: string,
  nodeId: string,
  port: string,
) {
  const result = await getInstanceResult(workspaceId, projectId, {
    node_id: nodeId,
    call_path: [],
  });
  const candidate = result.outputs?.[port];
  if (!candidate || !("artifact_id" in candidate)) return null;
  return getArtifactTableSchema(workspaceId, candidate.artifact_id);
}

export function useStartTableReview(
  input: UseStartTableReviewInput,
): StartTableReviewController {
  // The async continuation reads the live session through this ref, so a
  // schema fetch that outlives a render validates against current state.
  const latestRef = React.useRef(input);
  React.useLayoutEffect(() => {
    latestRef.current = input;
  }, [input]);

  const inFlightOperationIdRef = React.useRef<string | null>(null);
  const [starting, setStarting] = React.useState(false);

  const startTableReview = React.useCallback(
    (source: PaneSource, artifact: ArtifactRef) => {
      const atStart = latestRef.current;
      if (
        inFlightOperationIdRef.current !== null ||
        !atStart.canEditProject ||
        !atStart.localAuthoringEnabled
      ) {
        return;
      }
      const decisionSpec = atStart.registry?.nodes.find(
        (spec) => spec.operator_id === TABLE_APPLY_DECISIONS_OPERATOR_ID,
      );
      if (!decisionSpec) return;
      const anchor = resolveTableReviewAnchor(source, atStart.cardLayer.edges);
      if (!anchor) return;
      const createId = atStart.createId ?? createUuid;
      const operationId = createId();
      const startedScope = {
        workspaceId: atStart.workspaceId,
        projectId: atStart.projectId,
        graphId: atStart.openGraphId,
      };
      inFlightOperationIdRef.current = operationId;
      setStarting(true);
      void (async () => {
        try {
          let suggestedConfig: Record<string, unknown> = {};
          try {
            const schema = await getArtifactTableSchema(
              atStart.workspaceId,
              artifact.artifact_id,
            );
            const review = tableReviewHints(atStart.nodes, anchor);
            const [sampleRows, candidates] = await Promise.all([
              loadReviewSample(
                atStart.workspaceId,
                artifact.artifact_id,
                schema,
              ),
              review?.candidate_port &&
              anchor.itemsSourceNodeId &&
              atStart.projectId &&
              atStart.openGraphId
                ? loadCandidateSchema(
                    atStart.workspaceId,
                    atStart.projectId,
                    atStart.openGraphId,
                    anchor.itemsSourceNodeId,
                    review.candidate_port,
                  ).catch(() => null)
                : null,
            ]);
            suggestedConfig = resolveSuggestedDecisionConfig(
              schema.columns,
              sampleRows,
              review,
              candidates?.columns,
            );
          } catch {
            // Schema lookup is best-effort; the inline key prompt lets the user pick a column.
          }
          const live = latestRef.current;
          if (inFlightOperationIdRef.current !== operationId) return;
          if (
            !sameTableReviewScope(startedScope, {
              workspaceId: live.workspaceId,
              projectId: live.projectId,
              graphId: live.openGraphId,
            })
          ) {
            return;
          }
          if (!live.canEditProject || !live.localAuthoringEnabled) return;
          const created = live.newStepBeside(decisionSpec, anchor.anchorId, {});
          if (!created) return;
          const nodeWithConfig = {
            ...created,
            config: { ...created.config, ...suggestedConfig },
          };
          const plan = buildTableReviewInsertPlan({
            newNode: nodeWithConfig,
            anchor,
            artifact,
            nodes: live.nodes,
            edges: live.edges,
            cards: live.cardLayer.nodes,
            cardEdges: live.cardLayer.edges,
            registry: live.registry
              ? { artifact_types: live.registry.artifact_types }
              : null,
            openMapPaneInStage: live.openMapPaneInStage,
            createId: live.createId,
          });
          live.applyAuthoringCommands(plan.commands);
          live.toastManager.add({
            title: "Review decisions added",
            description:
              "Edits update downstream steps while the original output stays untouched.",
            type: "info",
          });
          live.clearEmptyReview();
          live.openStageDecisionQueue(
            nodeWithConfig.id,
            plan.companion,
            plan.withCandidates,
          );
        } finally {
          if (inFlightOperationIdRef.current === operationId) {
            inFlightOperationIdRef.current = null;
            setStarting(false);
          }
        }
      })();
    },
    [],
  );

  return { starting, startTableReview };
}
