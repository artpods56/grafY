/**
 * The Stage laid over the canvas: at most four panes in one split tree.
 * Every value here is JSON, so a URL and a saved layout can both store a view.
 * This module imports no React, DOM, or fetch.
 */

import type { ArtifactRef } from "@/lib/api";

/** A Stage never opens a fifth pane. */
export const MAX_STAGE_PANES = 4;

/** The narrowest share of a split, so neither pane collapses to a sliver. */
export const MIN_SPLIT_RATIO = 0.2;
export const MAX_SPLIT_RATIO = 0.8;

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
  | { readonly kind: "decision-queue"; readonly nodeId: string }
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

export interface StagePane {
  readonly id: string;
  readonly source: PaneSource;
  readonly mode?: string | null;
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
