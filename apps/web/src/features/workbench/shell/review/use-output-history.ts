"use client";

import useSWR from "swr";

import { getInstanceHistory } from "@/lib/api/runs";
import type { InstanceHistory } from "@/lib/api/contract";

/** How many earlier outputs are read (B7 keeps 20). */
export const HISTORY_LIMIT = 20;

export type OutputHistoryKey = readonly [
  "instance-history",
  string,
  string,
  string,
  string,
  string,
];

export function loadOutputHistory([
  ,
  workspaceId,
  projectId,
  graphId,
  nodeId,
]: OutputHistoryKey): Promise<InstanceHistory> {
  return getInstanceHistory(workspaceId, projectId, {
    graphId,
    nodeId,
    limit: HISTORY_LIMIT,
  });
}

/**
 * One step's output history (B7), newest first. Keyed by the step's stored
 * result, so a new output reads it again; Review and the run notice share it.
 */
export function useOutputHistory({
  workspaceId,
  projectId,
  graphId,
  nodeId,
  fingerprint,
}: {
  readonly workspaceId: string;
  readonly projectId: string | null;
  readonly graphId: string | null;
  readonly nodeId: string | null;
  readonly fingerprint: string | null;
}) {
  const key: OutputHistoryKey | null =
    projectId && graphId && nodeId
      ? [
          "instance-history",
          workspaceId,
          projectId,
          graphId,
          nodeId,
          fingerprint ?? "none",
        ]
      : null;
  return useSWR(key, loadOutputHistory, { keepPreviousData: true });
}
