"use client";

import { createContext, useContext } from "react";
import useSWR from "swr";

import type { InstanceHistory } from "@/lib/api/contract";
import { getInstanceHistory } from "@/lib/api/runs";
import { record } from "./artifact-renderers/payload";

export const RecognitionHistoryScope = createContext<{
  workspaceId: string;
  projectId: string;
  graphId: string;
  callPath: readonly string[];
} | null>(null);

export type ResultOrigin = {
  nodeId: string;
  port: string;
  fingerprint?: string | null;
  historyId?: string | null;
  /** Whether the displayed artifact is the producer's fresh, single result. */
  isCurrentSingle?: boolean;
};

export function recognitionSource(
  history: InstanceHistory,
  origin: ResultOrigin,
  resultId: string,
  hasRaster: boolean,
) {
  const matches = history.entries.filter((entry) => {
    if (
      origin.historyId
        ? entry.id !== origin.historyId
        : !entry.current || entry.fingerprint !== origin.fingerprint
    )
      return false;
    const output = entry.outputs?.[origin.port];
    if (!output) return false;
    const refs = "item_refs" in output ? output.item_refs : [output];
    return refs.some(
      (ref) =>
        ref.artifact_id === resultId &&
        ref.artifact_type === "ocr.tiff_recognized_text" &&
        ref.schema_version === 1,
    );
  });
  const entry = matches[0];
  if (matches.length !== 1 || !entry?.run_id) return "Unknown";
  const crop = record(entry.settings?.config)?.crop_source;
  if (crop === "Original TIFF") return "Original TIFF";
  if (crop === "Preprocessed raster")
    return hasRaster ? "Virtual raster" : "Original TIFF";
  return "Unknown";
}

// Only mounted while the details are open. Never consult the editable node.
export function useRecognitionSource(
  workspaceId: string,
  resultId: string | undefined,
  origin: ResultOrigin | undefined,
  hasRaster: boolean,
) {
  const scope = useContext(RecognitionHistoryScope);
  const { data, error } = useSWR(
    scope &&
      scope.workspaceId === workspaceId &&
      resultId &&
      origin &&
      (origin.fingerprint || origin.historyId)
      ? (["recognition-source", scope, origin, resultId, hasRaster] as const)
      : null,
    async ([, scope, origin, id, raster]) => {
      const history = await getInstanceHistory(
        scope.workspaceId,
        scope.projectId,
        {
          graphId: scope.graphId,
          nodeId: origin.nodeId,
          callPath: scope.callPath,
        },
      );
      return recognitionSource(history, origin, id, raster);
    },
    { keepPreviousData: false, shouldRetryOnError: false },
  );
  return error ? "Unknown" : (data ?? "Unknown");
}
