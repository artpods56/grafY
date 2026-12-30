/**
 * The Stage laid over the canvas: at most eight panes in one split tree.
 * Every value here is JSON, so a URL and a saved layout can both store a view.
 * This module imports no React, DOM, or fetch.
 */

import type { ArtifactValueFilter } from "@/lib/api/contract";
import type { ArtifactRef } from "@/lib/api";

/** A Stage never opens a ninth pane. The room stores no more in a saved view. */
export const MAX_STAGE_PANES = 8;

/** The narrowest share of a split, so neither pane collapses to a sliver. */
export const MIN_SPLIT_RATIO = 0.2;
export const MAX_SPLIT_RATIO = 0.8;

/**
 * The map's share when paired with a review table: map on the left at full
 * height, review on the right where a pinned live tool can split beneath it.
 */
export const DECISION_QUEUE_MAP_SPLIT_RATIO = 0.46;

/** `row` stacks panes side by side. `col` stacks them one above the other. */
export type SplitAxis = "row" | "col";

export type SplitNode =
  | { readonly kind: "leaf"; readonly paneId: string }
  | {
      readonly kind: "split";
      readonly id: string;
      readonly axis: SplitAxis;
      readonly ratio: number;
      readonly first: SplitNode;
      readonly second: SplitNode;
    };

export interface LiveToolSource {
  readonly kind: "live-tool";
  /** Omitted for a local node. A Graph alone calls its public interface. */
  readonly graphId?: string | null;
  readonly nodeId?: string | null;
  /** Null follows the companion map. An empty list keeps results in the table. */
  readonly targetMapPaneIds?: readonly string[] | null;
  readonly paused?: boolean;
  readonly queryNameColumn?: string | null;
  readonly queryLonColumn?: string | null;
  readonly queryLatColumn?: string | null;
  /** Searches by name alone, whatever coordinates the record has. */
  readonly queryIgnoreCoordinates?: boolean;
  readonly outputPort?: string | null;
  /** The result columns read as these roles; unset detects them by name. */
  readonly outputIdColumn?: string | null;
  readonly outputLabelColumn?: string | null;
  readonly outputLonColumn?: string | null;
  readonly outputLatColumn?: string | null;
}

export type LiveToolPatch = Partial<Omit<LiveToolSource, "kind">>;

export function liveToolSourceKey(source: LiveToolSource): string {
  return JSON.stringify([source.graphId, source.nodeId]);
}

export function sameLiveToolTarget(
  a: LiveToolSource,
  b: LiveToolSource,
): boolean {
  return liveToolSourceKey(a) === liveToolSourceKey(b);
}

/** The same review supplies the items and their linked candidate table. */
export type DecisionQueueSource = {
  readonly kind: "decision-queue";
  readonly nodeId: string;
  readonly role?: "candidates";
};

export function isDecisionTable(
  source: PaneSource | undefined,
): source is DecisionQueueSource & { readonly role?: undefined } {
  return source?.kind === "decision-queue" && !source.role;
}

export const DECISION_ITEMS_SPLIT_RATIO = 0.6;

/** What a pane shows. Each variant names the record it needs and nothing else. */
export type PaneSource =
  | {
      readonly kind: "output";
      readonly nodeId: string;
      readonly port: string;
      readonly historyId?: string | null;
    }
  | { readonly kind: "card"; readonly cardId: string }
  | {
      readonly kind: "artifact";
      readonly ref: ArtifactRef;
      readonly title?: string;
    }
  | { readonly kind: "node"; readonly nodeId: string }
  | { readonly kind: "review-slot"; readonly role: "source" | "output" }
  | DecisionQueueSource
  | LiveToolSource
  /** The Graph as an interactive data-flow map that drives the other panes. */
  | { readonly kind: "flow" }
  | {
      /**
       * What a fresh split opens on: a chooser that asks what to show beside
       * the pane that was split. It is ephemeral, so it never enters a URL.
       */
      readonly kind: "chooser";
      /** The pane the person clicked Split on; drives contextual lineage suggestions. */
      readonly originPaneId?: string | null;
      /** Materialized artifact id of the origin pane when Split was clicked, if any. */
      readonly originArtifactId?: string | null;
    };

/** An edge of a pane, or of the whole Stage, that a dragged pane docks along. */
export type PaneDropSide = "left" | "right" | "top" | "bottom";
/** Where a dragged pane lands on another pane: swapped in, or docked to a side. */
export type PaneDropZone = "center" | PaneDropSide;
/**
 * Where a pane dragged by its header goes: onto another pane, or along a whole
 * edge of the Stage (full width across the top or bottom, full height left or right).
 */
export type StageDropTarget =
  | {
      readonly kind: "pane";
      readonly paneId: string;
      readonly zone: PaneDropZone;
    }
  | { readonly kind: "root"; readonly side: PaneDropSide };

export interface StagePane {
  readonly id: string;
  readonly source: PaneSource;
  readonly mode?: string | null;
  /**
   * The pane's ordered visible table columns, when it shows a table and the
   * person picked a layout. Absent or null means the renderer's default.
   */
  readonly filters?: readonly ArtifactValueFilter[];
  readonly visibleColumns?: readonly string[] | null;
}

/**
 * A flow that drives several panes together. `itemIndex` is 0-based; the URL's
 * `item` is the 1-based page a person reads.
 */
export type StageCoordinator =
  | {
      readonly kind: "sequence-review";
      readonly nodeId: string;
      readonly port: string;
      readonly itemIndex: number;
      readonly compare: string | null;
      readonly history: string | null;
    }
  | { readonly kind: "decision-queue"; readonly nodeId: string };

export interface StageView {
  readonly id: string;
  readonly title?: string;
  readonly root: SplitNode;
  readonly panes: Readonly<Record<string, StagePane>>;
  readonly activePaneId: string;
  readonly maximizedPaneId: string | null;
  readonly coordinator: StageCoordinator | null;
}
