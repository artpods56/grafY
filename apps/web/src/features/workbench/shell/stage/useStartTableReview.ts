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
  getArtifactTablePage,
  getArtifactTableSchema,
  type ArtifactRef,
  type NodeRegistry,
  type NodeSpec,
  type SavedGraphNode,
} from "@/lib/api";

import type { GraphCommand } from "../../authoring/graph-document";
import type { WorkflowEdge, WorkflowNode } from "../../authoring/types";
import { createUuid } from "../../authoring/uuid";
import type {
  ArtifactViewerEdge,
  ArtifactViewerNode,
} from "../../artifacts/artifact-viewer";
import type { WorkbenchToastManager } from "../notices/NoticeHost";
import {
  buildTableReviewInsertPlan,
  resolveSuggestedDecisionConfig,
  resolveTableReviewAnchor,
  sameTableReviewScope,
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
  readonly artifactViewers: {
    readonly nodes: readonly ArtifactViewerNode[];
    readonly edges: readonly ArtifactViewerEdge[];
  };
  readonly registry: NodeRegistry | null;
  /** A map pane already open in the Stage, preferred as the queue's companion. */
  readonly openMapPaneInStage: PaneSource | null;
  /** `canvas.newStepBeside`: place the step's node beside the anchor, uncommitted. */
  readonly newStepBeside: (
    spec: NodeSpec,
    besideNodeId: string,
    bindings: Readonly<Record<string, { id: string; schema_version: number }>>,
  ) => SavedGraphNode | null;
  readonly applyAuthoringCommands: (commands: readonly GraphCommand[]) => void;
  readonly toastManager: WorkbenchToastManager;
  readonly openStageDecisionQueue: (
    nodeId: string,
    companionSource?: PaneSource | null,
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
      const anchor = resolveTableReviewAnchor(
        source,
        atStart.artifactViewers.edges,
      );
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
            const samplePage = await getArtifactTablePage(
              atStart.workspaceId,
              artifact.artifact_id,
              0,
              200,
              schema.columns.map((column) => column.id),
              128,
            ).catch(() => null);
            const sampleRows = samplePage
              ? samplePage.rows.map((row) =>
                  Object.fromEntries(
                    Object.entries(row).map(([colId, cell]) => [
                      colId,
                      cell.display,
                    ]),
                  ),
                )
              : undefined;
            suggestedConfig = resolveSuggestedDecisionConfig(
              schema.columns,
              sampleRows,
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
            viewers: live.artifactViewers.nodes,
            viewerEdges: live.artifactViewers.edges,
            registry: live.registry
              ? { artifact_types: live.registry.artifact_types }
              : null,
            openMapPaneInStage: live.openMapPaneInStage,
            keyColumn: suggestedConfig.key_column,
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
          live.openStageDecisionQueue(nodeWithConfig.id, plan.companion);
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
