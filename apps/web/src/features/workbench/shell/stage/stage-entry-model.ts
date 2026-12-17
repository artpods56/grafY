/**
 * The pure decisions behind what the Stage opens on: the default entry when
 * the View switch opens with nothing remembered, the review target a one-card
 * selection implies, and the per-pane facts the header and Run read. Extracted
 * from Workbench so they are testable without a renderer. This module imports
 * no React, DOM, or fetch.
 */

import { cardArtifactRefs } from "../../artifacts/artifact-card";
import type {
  ArtifactViewerEdge,
  ArtifactViewerNode,
} from "../../artifacts/artifact-viewer";
import type { WorkflowNode } from "../../authoring/types";
import {
  defaultReviewTarget,
  type ReviewableOutput,
} from "../review/reviewable";
import type { FreshnessPane } from "../run/run-freshness-model";
import { samePaneSource, type PaneSourceOption } from "./pane-source-options";
import { isStageStep } from "./stage-sources";
import type { PaneSource, StageView } from "./stage-types";

/**
 * What the Stage opens on when `reopenLast()` found nothing to reopen: a
 * sequence review of the default output, a single card or step pane, or the
 * empty review.
 */
export type DefaultStageEntry =
  | {
      readonly kind: "sequence-review";
      readonly nodeId: string;
      readonly port: string;
    }
  | { readonly kind: "single"; readonly source: PaneSource }
  | { readonly kind: "empty-review" };

export interface DefaultStageEntryInput {
  /** The open Graph's reviewable outputs, in Steps order. */
  readonly reviewOutputs: readonly ReviewableOutput[];
  /** The last output reviewed in this Graph, when it is still there. */
  readonly lastReviewed: {
    readonly nodeId: string;
    readonly port: string;
  } | null;
  /** Whether a step has a stored result to review. */
  readonly hasStoredResult: (nodeId: string) => boolean;
  /** The canvas' artifact viewer cards, in card order. */
  readonly viewers: readonly ArtifactViewerNode[];
  /** The open Graph's nodes. */
  readonly nodes: readonly WorkflowNode[];
}

/**
 * The View switch's priority when nothing was remembered: the default review
 * target (last reviewed, else first with a stored result, else the first),
 * else the first card that holds artifacts (else the first card), else the
 * first step the Stage can open, else the empty review.
 */
export function resolveDefaultStageEntry(
  input: DefaultStageEntryInput,
): DefaultStageEntry {
  const target = defaultReviewTarget(
    input.reviewOutputs,
    input.lastReviewed,
    input.hasStoredResult,
  );
  if (target) {
    return {
      kind: "sequence-review",
      nodeId: target.nodeId,
      port: target.port,
    };
  }
  const withArtifact = input.viewers.find(
    (viewer) => cardArtifactRefs(viewer.data.artifactRef).length > 0,
  );
  const viewer = withArtifact ?? input.viewers[0];
  if (viewer) {
    return { kind: "single", source: { kind: "card", cardId: viewer.id } };
  }
  const step = input.nodes.find((node) => isStageStep(node));
  if (step) {
    return { kind: "single", source: { kind: "node", nodeId: step.id } };
  }
  return { kind: "empty-review" };
}

/** What a one-card selection opens Review on, or null when it opens none. */
export type SelectionReviewTarget =
  | { readonly kind: "decision-queue"; readonly nodeId: string }
  | {
      readonly kind: "sequence";
      readonly nodeId: string;
      readonly port: string;
    }
  | null;

export interface SelectionReviewTargetInput {
  readonly selectedNodeIds: readonly string[];
  readonly isDecisionStep: (nodeId: string) => boolean;
  readonly reviewOutputs: readonly ReviewableOutput[];
  readonly viewerEdges: readonly ArtifactViewerEdge[];
  readonly isReviewable: (nodeId: string, port: string) => boolean;
}

/**
 * The review target a single held card implies: its own decision queue or
 * output, else the queue of the step that feeds it, else the reviewable output
 * of the step that feeds it. More than one selection, or none, is no target.
 */
export function resolveSelectionReviewTarget(
  input: SelectionReviewTargetInput,
): SelectionReviewTarget {
  const [onlySelectedCardId] = input.selectedNodeIds;
  if (!onlySelectedCardId || input.selectedNodeIds.length !== 1) return null;
  if (input.isDecisionStep(onlySelectedCardId)) {
    return { kind: "decision-queue", nodeId: onlySelectedCardId };
  }
  const own = input.reviewOutputs.find(
    (output) => output.nodeId === onlySelectedCardId,
  );
  if (own) return { kind: "sequence", nodeId: own.nodeId, port: own.port };
  const feed = input.viewerEdges.find(
    (edge) => edge.target === onlySelectedCardId,
  );
  if (feed && input.isDecisionStep(feed.source)) {
    return { kind: "decision-queue", nodeId: feed.source };
  }
  const port = feed?.data?.sourcePortName;
  return feed && port && input.isReviewable(feed.source, port)
    ? { kind: "sequence", nodeId: feed.source, port }
    : null;
}

/**
 * The decision queue the open view draws: the coordinator's node when it is
 * one, else the node of the view's own queue pane. Null when the view holds no
 * queue pane.
 */
export function decisionQueueNodeIdOf(
  stageView: StageView | null,
): string | null {
  if (!stageView) return null;
  const panes = Object.values(stageView.panes);
  const queued = panes.find((pane) => pane.source.kind === "decision-queue");
  if (!queued || queued.source.kind !== "decision-queue") return null;
  const coordinator = stageView.coordinator;
  return coordinator?.kind === "decision-queue"
    ? coordinator.nodeId
    : queued.source.nodeId;
}

/** The pane drawing the Graph as a data-flow map, when the view has one. */
export function openFlowPaneIdOf(stageView: StageView | null): string | null {
  if (!stageView) return null;
  return (
    Object.values(stageView.panes).find((pane) => pane.source.kind === "flow")
      ?.id ?? null
  );
}

/**
 * The open panes that draw a step's result, in pane order, each with the label
 * its source has in the picker: what Run names as out of date (#454). A card
 * counts through the step that feeds it; a pane whose source the picker does
 * not list has no title and is left out.
 */
export function stageFreshnessPanes(
  stageView: StageView | null,
  viewerEdges: readonly ArtifactViewerEdge[],
  stageOptions: readonly PaneSourceOption[],
): FreshnessPane[] {
  const freshnessPanes: FreshnessPane[] = [];
  if (!stageView) return freshnessPanes;
  for (const pane of Object.values(stageView.panes)) {
    const source = pane.source;
    const nodeId =
      source.kind === "output"
        ? source.nodeId
        : source.kind === "card"
          ? viewerEdges.find((edge) => edge.target === source.cardId)?.source
          : undefined;
    if (!nodeId) continue;
    const title = stageOptions.find((option) =>
      samePaneSource(option.source, source),
    )?.label;
    if (title) freshnessPanes.push({ nodeId, title });
  }
  return freshnessPanes;
}
