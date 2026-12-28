/**
 * What a Stage pane can be pointed at, as plain data: the rows the source
 * picker and the split chooser list, and how two sources compare. This module
 * imports no React, DOM, or fetch.
 */

import { sameLiveToolTarget, type PaneSource } from "./stage-types";

export type PaneSourceGroup = "graph" | "outputs" | "cards" | "tools" | "steps";

/**
 * The row's leading mark. An artifact row carries its artifact type, so the
 * picker tints the icon with the same colour the type's ports and pipes wear
 * on the canvas; settings and decision rows name their fixed kind.
 */
export type PaneSourceMark =
  | { readonly kind: "artifact"; readonly artifactTypeId: string | null }
  | { readonly kind: "settings" }
  | { readonly kind: "decisions" }
  | { readonly kind: "flow" };

export interface PaneSourceOption {
  readonly id: string;
  readonly group: PaneSourceGroup;
  readonly mark: PaneSourceMark;
  readonly label: string;
  readonly detail?: string;
  readonly source: PaneSource;
}

export const PANE_SOURCE_GROUPS: readonly {
  readonly id: PaneSourceGroup;
  readonly label: string;
}[] = [
  // The whole Graph leads: one row, and every other row is a part of it.
  { id: "graph", label: "Graph" },
  // Cards come next: a graph holds a few of them and they carry the author's
  // own titles, while step outputs repeat operator names.
  { id: "cards", label: "Canvas cards" },
  { id: "outputs", label: "Step outputs" },
  // A place lookup pinned to a pane: it follows the review's record in hand.
  { id: "tools", label: "Live tools" },
  { id: "steps", label: "Step settings" },
];

/** The Stage tile that draws the Graph as a data-flow map. */
export const FLOW_PANE_OPTION: PaneSourceOption = {
  id: "flow",
  group: "graph",
  mark: { kind: "flow" },
  label: "Data flow",
  detail: "Interactive pipeline & lineage map",
  source: { kind: "flow" },
};

/**
 * Whether two sources name the same thing. An artifact is compared by its ref,
 * not its display title, and a missing `historyId` is the latest run.
 */
export function samePaneSource(
  a: PaneSource | null | undefined,
  b: PaneSource | null | undefined,
): boolean {
  if (!a || !b) return false;
  switch (a.kind) {
    case "output":
      return (
        b.kind === "output" &&
        a.nodeId === b.nodeId &&
        a.port === b.port &&
        (a.historyId ?? null) === (b.historyId ?? null)
      );
    case "card":
      return b.kind === "card" && a.cardId === b.cardId;
    case "artifact":
      return (
        b.kind === "artifact" &&
        a.ref.artifact_id === b.ref.artifact_id &&
        a.ref.artifact_type === b.ref.artifact_type &&
        a.ref.schema_version === b.ref.schema_version &&
        (a.ref.content_hash ?? null) === (b.ref.content_hash ?? null)
      );
    case "node":
      return b.kind === "node" && a.nodeId === b.nodeId;
    case "review-slot":
      return b.kind === "review-slot" && a.role === b.role;
    case "decision-queue":
      return (
        b.kind === "decision-queue" &&
        a.nodeId === b.nodeId &&
        a.role === b.role
      );
    case "live-tool":
      return b.kind === "live-tool" && sameLiveToolTarget(a, b);
    case "flow":
      return b.kind === "flow";
    case "chooser":
      return (
        b.kind === "chooser" &&
        (a.originPaneId ?? null) === (b.originPaneId ?? null)
      );
    default: {
      const exhaustive: never = a;
      return exhaustive;
    }
  }
}
