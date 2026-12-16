/**
 * A read-only `LiveToolPaneModel` built purely from a followed View session's
 * shared candidates (`ViewSessionPane.candidates`). The pane that draws it
 * never invokes the live tool: rows, status and errors come from the
 * session's snapshot alone.
 *
 * This module imports no React and no DOM, so the mapping is unit-tested
 * directly.
 */

import type { components } from "@/lib/api/generated/grafy";

import type { PlaceCandidateRow } from "../../artifacts/presentation/place-candidates-model";
import type { LiveToolPaneModel } from "./LiveToolCandidatesPane";

export type SharedCandidates = components["schemas"]["ViewSessionCandidates"];

/** The words the pane shows, supplied by the caller (i18n lives there). */
export interface SharedCandidatesLabels {
  /** While the session's lookup is still pending. */
  readonly pending: string;
  /** When the lookup failed and the session named no error. */
  readonly failed: string;
  /** When the lookup answered with no rows. */
  readonly noResults: string;
  /** The status line while rows are shared. */
  readonly candidates: string;
}

/** One shared row as the candidates table draws it. */
function sharedRow(
  row: components["schemas"]["ViewSessionCandidate"],
  index: number,
  pinIndex: number | null,
): PlaceCandidateRow {
  return {
    index: index + 1,
    id: row.id,
    label: row.label,
    source: "",
    lon: row.lon ?? null,
    lat: row.lat ?? null,
    pinIndex,
    distanceKm: null,
    matchedBy: null,
    detail: row.score != null ? `Score ${row.score}` : null,
    scanUrl: null,
    attributes: {},
  };
}

/**
 * The pane model for a `live-tool` pane whose session shares candidates:
 * `pending` loads, `failed` errors, `ready` with no rows says so, and
 * `ready` rows are drawn without any Choose action.
 */
export function sharedLiveToolModel({
  toolNodeId,
  targetKey,
  toolTitle,
  candidates,
  labels,
}: {
  readonly toolNodeId: string | null;
  readonly targetKey: string;
  readonly toolTitle: string;
  readonly candidates: SharedCandidates;
  readonly labels: SharedCandidatesLabels;
}): LiveToolPaneModel {
  const nodeId = toolNodeId ?? "";
  const base = {
    toolNodeId,
    targetKey,
    toolTitle,
    query: null,
    chosenCandidateId: null,
    hoveredCandidateId: null,
    // Read-only: the table shows the shared rows but offers no Choose.
    canChoose: false,
    idleMessage: "",
    onChoose: () => undefined,
    onHover: () => undefined,
    onRetry: () => undefined,
  };
  switch (candidates.status) {
    case "pending":
      return {
        ...base,
        phase: {
          kind: "loading",
          requestId: 0,
          recordKey: "",
          recordLabel: "",
          toolNodeId: nodeId,
          toolTitle,
        },
        statusLine: labels.pending,
        rows: [],
      };
    case "failed": {
      const message = candidates.error || labels.failed;
      return {
        ...base,
        phase: {
          kind: "error",
          recordKey: "",
          recordLabel: "",
          toolNodeId: nodeId,
          toolTitle,
          reason: "failed",
          message,
        },
        statusLine: message,
        rows: [],
      };
    }
    case "ready": {
      let pins = 0;
      const rows = candidates.rows.map((row, index) => {
        const located = row.lon != null && row.lat != null;
        return sharedRow(row, index, located ? (pins += 1) : null);
      });
      if (rows.length === 0) {
        return {
          ...base,
          phase: {
            kind: "empty",
            recordKey: "",
            recordLabel: "",
            toolNodeId: nodeId,
            toolTitle,
            query: null,
          },
          statusLine: labels.noResults,
          rows: [],
        };
      }
      return {
        ...base,
        phase: {
          kind: "ready",
          recordKey: "",
          recordLabel: "",
          toolNodeId: nodeId,
          toolTitle,
          candidates: { source: toolTitle, query: null, near: null, rows: [] },
          artifactRef: null,
        },
        statusLine: labels.candidates,
        rows,
      };
    }
  }
}
