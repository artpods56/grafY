/**
 * What a Stage pane can be pointed at, as plain data: the rows the source
 * picker and the split chooser list, and how two sources compare. This module
 * imports no React, DOM, or fetch.
 */

import type { PaneSource } from "./stage-types";

export type PaneSourceGroup = "outputs" | "cards" | "steps";

/**
 * The row's leading mark. An artifact row carries its artifact type, so the
 * picker tints the icon with the same colour the type's ports and pipes wear
 * on the canvas; settings and decision rows name their fixed kind.
 */
export type PaneSourceMark =
  | { readonly kind: "artifact"; readonly artifactTypeId: string | null }
  | { readonly kind: "settings" }
  | { readonly kind: "decisions" };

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
  // Cards come first: a graph holds a few of them and they carry the author's
  // own titles, while step outputs repeat operator names.
  { id: "cards", label: "Canvas cards" },
  { id: "outputs", label: "Step outputs" },
  { id: "steps", label: "Step settings" },
];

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
      return b.kind === "decision-queue" && a.nodeId === b.nodeId;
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
