/**
 * Starting a table review (`table.apply_decisions`) from a Stage pane: where
 * the new step anchors, which config columns are suggested for it, which graph
 * commands insert it inline, and which map opens beside it. Plain data in and
 * out — no React, no DOM, no fetch — so the async workflow in
 * `useStartTableReview` is a thin shell over these functions.
 */

import type {
  ArtifactRef,
  ArtifactTypeSpec,
  NodeSpec,
  SavedGraphNode,
} from "@/lib/api";

import type { GraphCommand } from "../../authoring/graph-document";
import type { WorkflowEdge, WorkflowNode } from "../../authoring/types";
import type {
  ArtifactViewerEdge,
  ArtifactViewerNode,
} from "../../artifacts/artifact-viewer";
import {
  buildInlineDecisionInsertCommands,
  findSafeKeyColumn,
  suggestDecisionColumns,
  type InlineDecisionEdgeRef,
  type TablePayloadColumn,
} from "./decision-queue-model";
import {
  DECISION_ITEMS_PORT,
  findCompanionMapSourceForDecisionNode,
} from "./stage-sources";
import type { PaneSource } from "./stage-types";

/**
 * Where a new review step anchors and what feeds its `items` port. `output`
 * sources anchor on and read their own step; `card` sources anchor on the step
 * feeding the card (the card itself when nothing feeds it) and read that
 * step's output port. Any other source cannot start a review, so null.
 */
export interface TableReviewAnchor {
  /** The node `canvas.newStepBeside` places the review step beside. */
  readonly anchorId: string;
  readonly itemsSourceNodeId: string | null;
  readonly itemsSourcePort: string | null;
  readonly sourceCardId: string | null;
}

export function resolveTableReviewAnchor(
  source: PaneSource,
  viewerEdges: readonly ArtifactViewerEdge[],
): TableReviewAnchor | null {
  if (source.kind === "output") {
    return {
      anchorId: source.nodeId,
      itemsSourceNodeId: source.nodeId,
      itemsSourcePort: source.port,
      sourceCardId: null,
    };
  }
  if (source.kind === "card") {
    const feed = viewerEdges.find((edge) => edge.target === source.cardId);
    return {
      anchorId: feed?.source ?? source.cardId,
      itemsSourceNodeId: feed?.data?.sourcePortName ? feed.source : null,
      itemsSourcePort: feed?.data?.sourcePortName ?? null,
      sourceCardId: source.cardId,
    };
  }
  return null;
}

/**
 * The config a fresh review step opens with: the suggested column bindings,
 * with `key_column` set to a column that is unique in the sample rows when one
 * exists and dropped when the table has no safe unique key (the inline key
 * prompt then lets the person pick a column).
 */
export function resolveSuggestedDecisionConfig(
  columns: readonly TablePayloadColumn[],
  sampleRows?: readonly Readonly<Record<string, unknown>>[],
): Record<string, unknown> {
  const suggested = suggestDecisionColumns(columns);
  const safeKey = findSafeKeyColumn(columns, sampleRows);
  const config: Record<string, unknown> = { ...suggested };
  if (safeKey) {
    config.key_column = safeKey;
  } else {
    delete config.key_column;
  }
  return config;
}

/**
 * Whether the items table is a `table.match_places` `matched` output keyed on
 * `reference_id`: then its `alternatives` port feeds the review's `candidates`
 * port, so older materialized matches get their ranking back.
 */
export function shouldIncludeRankingPort(
  producerSpec: NodeSpec | null | undefined,
  itemsSourcePort: string | null,
  keyColumn: unknown,
): boolean {
  return (
    producerSpec?.operator_id === "table.match_places" &&
    itemsSourcePort === "matched" &&
    keyColumn === "reference_id" &&
    producerSpec.outputs.some((port) => port.name === "alternatives")
  );
}

/** The project and graph a start attempt belongs to. */
export interface TableReviewScope {
  readonly workspaceId: string;
  readonly projectId: string | null;
  readonly graphId: string | null;
}

/**
 * Whether a completion still belongs to the session that started it. A late
 * async schema read that lands after the project or graph switched is
 * discarded rather than applied to the graph that is open now.
 */
export function sameTableReviewScope(
  started: TableReviewScope,
  current: TableReviewScope,
): boolean {
  return (
    started.workspaceId === current.workspaceId &&
    started.projectId === current.projectId &&
    started.graphId === current.graphId
  );
}

export interface TableReviewInsertPlanInput {
  /** The review step as `canvas.newStepBeside` produced it, with suggested config merged. */
  readonly newNode: SavedGraphNode;
  readonly anchor: TableReviewAnchor;
  readonly artifact: ArtifactRef;
  readonly nodes: readonly WorkflowNode[];
  readonly edges: readonly WorkflowEdge[];
  readonly viewers: readonly ArtifactViewerNode[];
  readonly viewerEdges: readonly ArtifactViewerEdge[];
  readonly registry: {
    readonly artifact_types: readonly ArtifactTypeSpec[];
  } | null;
  /** A map pane already open in the Stage; preferred as the queue's companion. */
  readonly openMapPaneInStage: PaneSource | null;
  /** The suggested config's `key_column`, for the ranking-port check. */
  readonly keyColumn: unknown;
  readonly createId?: () => string;
}

export interface TableReviewInsertPlan {
  readonly commands: readonly GraphCommand[];
  /** The map the decision queue opens beside, or null for a full-width pane. */
  readonly companion: PaneSource | null;
}

/**
 * The commands that insert the review step inline behind its items source
 * (rewiring existing downstream edges onto `resolved`), and the companion map
 * source for the queue: the map pane already open in the Stage when there is
 * one, else the closest map the graph makes, searched with the pending items
 * edge in place so the queue's own branch is seen.
 */
export function buildTableReviewInsertPlan(
  input: TableReviewInsertPlanInput,
): TableReviewInsertPlan {
  const {
    newNode,
    anchor,
    artifact,
    nodes,
    edges,
    viewers,
    viewerEdges,
    registry,
    openMapPaneInStage,
    keyColumn,
    createId,
  } = input;
  const operatorIdByNodeId = new Map(
    nodes.map((node) => [node.id, node.data.spec.operator_id]),
  );
  // Older materialized matches lack a durable join key and a ranking.
  const producer = nodes.find((node) => node.id === anchor.itemsSourceNodeId)
    ?.data.spec;
  const includeRanking = shouldIncludeRankingPort(
    producer,
    anchor.itemsSourcePort,
    keyColumn,
  );
  const existingEdges: InlineDecisionEdgeRef[] = edges.map((edge) => ({
    id: edge.id,
    source: edge.source,
    sourcePort: edge.sourcePort,
    target: edge.target,
    targetPort: edge.targetPort,
    targetPlug: edge.targetPlug ?? null,
    enabled: edge.data?.enabled,
    collectionMode: edge.data?.collectionMode,
    projection: edge.data?.projection ?? null,
    conversionPath: edge.data?.conversionPath,
    routeOffset: edge.data?.routeOffset ?? null,
    targetOperatorId: operatorIdByNodeId.get(edge.target) ?? null,
  }));
  const commands = buildInlineDecisionInsertCommands({
    candidatesPort: includeRanking ? "alternatives" : undefined,
    newNode,
    sourceNodeId: anchor.itemsSourceNodeId,
    sourcePort: anchor.itemsSourcePort,
    sourceCardId: anchor.sourceCardId,
    sourceArtifactRef: artifact,
    existingEdges,
    createId,
  });
  const companion =
    openMapPaneInStage ??
    findCompanionMapSourceForDecisionNode({
      nodeId: newNode.id,
      nodes,
      edges:
        anchor.itemsSourceNodeId && anchor.itemsSourcePort
          ? [
              ...edges,
              {
                id: "pending-items-edge",
                source: anchor.itemsSourceNodeId,
                sourcePort: anchor.itemsSourcePort,
                target: newNode.id,
                targetPort: DECISION_ITEMS_PORT,
                data: {
                  enabled: true,
                  collectionMode: "direct",
                  conversionPath: [],
                },
              },
            ]
          : edges,
      viewers,
      viewerEdges,
      registry,
    });
  return { commands, companion };
}
