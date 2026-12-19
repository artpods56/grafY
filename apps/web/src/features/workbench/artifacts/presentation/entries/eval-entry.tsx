"use client";

import * as React from "react";
import useSWR from "swr";

import { artifactInlineContentUrl } from "@/lib/api/artifacts";

import { EvalArtifactRenderer } from "../../artifact-renderers/eval/eval-artifact-renderer";
import {
  parseEvalComparison,
  parseEvalItemResult,
  parseEvalSummary,
} from "../../artifact-renderers/eval/eval-payload";
import { usePaneChrome } from "../pane-chrome-context";
import type { PaneChromeSlots } from "../chrome-types";
import type {
  ArtifactPaneRendererProps,
  ArtifactPresentationEntry,
} from "../types";
import { presentationMetadata } from "./metadata-by-id";

async function fetchEvalPayload(url: string): Promise<unknown> {
  const response = await fetch(url, { credentials: "same-origin" });
  if (!response.ok) {
    throw new Error(`Could not load evaluation: ${response.status}`);
  }
  return response.json();
}

function evalStatus(
  previewKind: ArtifactPaneRendererProps["previewKind"],
  payload: unknown,
): string | null {
  if (previewKind === "eval-result") {
    const item = parseEvalItemResult(payload);
    return item ? item.scorer : null;
  }
  if (previewKind === "eval-summary") {
    const summary = parseEvalSummary(payload);
    return summary ? `${summary.scorer} · ${summary.item_count} items` : null;
  }
  if (previewKind === "eval-comparison") {
    const comparison = parseEvalComparison(payload);
    if (!comparison) return null;
    const scorer = comparison.candidates[0]?.scorer;
    const count = comparison.paired_item_count;
    return scorer
      ? `${scorer} · ${count} paired items`
      : `${count} paired items`;
  }
  return null;
}

function isEvalKind(
  previewKind: ArtifactPaneRendererProps["previewKind"],
): previewKind is "eval-result" | "eval-summary" | "eval-comparison" {
  return (
    previewKind === "eval-result" ||
    previewKind === "eval-summary" ||
    previewKind === "eval-comparison"
  );
}

function EvalPaneRenderer({
  workspaceId,
  artifact,
  previewKind,
}: ArtifactPaneRendererProps) {
  const url = artifactInlineContentUrl(workspaceId, artifact.artifact_id);
  const { data } = useSWR(url, fetchEvalPayload);
  const statusText = data === undefined ? null : evalStatus(previewKind, data);
  const slots = React.useMemo<PaneChromeSlots>(
    () => ({
      viewportBar: statusText ? { statusText } : null,
    }),
    [statusText],
  );
  usePaneChrome(slots);
  if (!isEvalKind(previewKind)) return null;
  return (
    <EvalArtifactRenderer
      workspaceId={workspaceId}
      artifactId={artifact.artifact_id}
      previewKind={previewKind}
      plateHeight="100%"
      interactive
    />
  );
}

export const EVAL_RESULT_ENTRY: ArtifactPresentationEntry = {
  ...presentationMetadata("eval-result"),
  PaneRenderer: EvalPaneRenderer,
};

export const EVAL_SUMMARY_ENTRY: ArtifactPresentationEntry = {
  ...presentationMetadata("eval-summary"),
  PaneRenderer: EvalPaneRenderer,
};
