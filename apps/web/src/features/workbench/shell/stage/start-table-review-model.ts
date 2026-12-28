/**
 * Starting a table review (`table.apply_decisions`) from a Stage pane: where
 * the new step anchors, which config columns are suggested for it, which graph
 * commands insert it inline, and which map opens beside it. Plain data in and
 * out — no React, no DOM, no fetch — so the async workflow in
 * `useStartTableReview` is a thin shell over these functions.
 */

import type { ArtifactRef, ArtifactTypeSpec, CanvasNode } from "@/lib/api";

import {
  outputReviewHints,
  suggestDecisionColumnPatch,
  type ReviewHints,
  type ReviewSample,
} from "../../config-ui/table-columns";
import type { GraphCommand } from "../../authoring/graph-document";
import type { WorkflowEdge, WorkflowNode } from "../../authoring/types";
import type {
  ArtifactCardEdge,
  ArtifactCardNode,
} from "../../artifacts/card-presentation";
import {
  buildInlineDecisionInsertCommands,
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
  cardEdges: readonly ArtifactCardEdge[],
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
    const feed = cardEdges.find((edge) => edge.target === source.cardId);
    return {
      anchorId: feed?.source ?? source.cardId,
      itemsSourceNodeId: feed?.data?.sourcePortName ? feed.source : null,
      itemsSourcePort: feed?.data?.sourcePortName ?? null,
      sourceCardId: source.cardId,
    };
  }
  return null;
}

export function tableReviewHints(
  nodes: readonly WorkflowNode[],
  anchor: TableReviewAnchor,
): ReviewHints {
  const producer = nodes.find((node) => node.id === anchor.itemsSourceNodeId);
  return outputReviewHints(producer?.data.spec.outputs, anchor.itemsSourcePort);
}

function defaultExclusions(
  columns: readonly TablePayloadColumn[] | undefined,
  defaults: readonly string[] = [],
  protectedIds: readonly (string | null | undefined)[],
): string[] {
  const available = columns && new Set(columns.map((column) => column.id));
  const ignored = new Set(defaults);
  for (const column of columns ?? []) {
    if (column.identity_hint === "ordinal") ignored.add(column.id);
  }
  return [...ignored]
    .filter(
      (id) => !protectedIds.includes(id) && (!available || available.has(id)),
    )
    .sort();
}

/** Only a fresh step gets exclusions. Auto-fill leaves the saved evidence policy alone. */
export function resolveSuggestedDecisionConfig(
  columns: readonly TablePayloadColumn[],
  sampleRows?: ReviewSample,
  review?: ReviewHints,
  candidateColumns?: readonly TablePayloadColumn[],
): Record<string, unknown> {
  const suggested = suggestDecisionColumnPatch(columns, {}, sampleRows, review);
  const config: Record<string, unknown> = { ...suggested };
  const ignored = defaultExclusions(columns, review?.ignored_item_columns, [
    suggested.key_column,
    suggested.lon_column,
    suggested.lat_column,
  ]);
  if (ignored.length) config.ignored_item_columns = ignored;
  if (review?.candidate_port && review.key_column === suggested.key_column) {
    if (review.candidate_key_column)
      config.candidate_key_column = review.candidate_key_column;
    if (review.candidate_id_column)
      config.candidate_id_column = review.candidate_id_column;
    const candidateIgnored = defaultExclusions(
      candidateColumns,
      review.ignored_candidate_columns,
      [
        review.candidate_key_column ?? review.key_column,
        review.candidate_id_column ?? "candidate_id",
        suggested.lon_column,
        suggested.lat_column,
      ],
    );
    if (candidateIgnored.length)
      config.ignored_candidate_columns = candidateIgnored;
  }
  return config;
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
  readonly newNode: CanvasNode;
  readonly anchor: TableReviewAnchor;
  readonly artifact: ArtifactRef;
  readonly nodes: readonly WorkflowNode[];
  readonly edges: readonly WorkflowEdge[];
  readonly cards: readonly ArtifactCardNode[];
  readonly cardEdges: readonly ArtifactCardEdge[];
  readonly registry: {
    readonly artifact_types: readonly ArtifactTypeSpec[];
  } | null;
  /** A map pane already open in the Stage; preferred as the queue's companion. */
  readonly openMapPaneInStage: PaneSource | null;
  readonly createId?: () => string;
}

export interface TableReviewInsertPlan {
  readonly commands: readonly GraphCommand[];
  /** The map the decision queue opens beside, or null for a full-width pane. */
  readonly companion: PaneSource | null;
  readonly withCandidates: boolean;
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
    cards,
    cardEdges,
    registry,
    openMapPaneInStage,
    createId,
  } = input;
  const operatorIdByNodeId = new Map(
    nodes.map((node) => [node.id, node.data.spec.operator_id]),
  );
  const review = tableReviewHints(nodes, anchor);
  const candidatesPort =
    review && review.key_column === newNode.config?.key_column
      ? review.candidate_port
      : undefined;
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
    candidatesPort: candidatesPort ?? undefined,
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
      cards,
      cardEdges,
      registry,
    });
  return { commands, companion, withCandidates: Boolean(candidatesPort) };
}
