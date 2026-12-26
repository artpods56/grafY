import { parseLosslessJson, stringifyLosslessJson } from "../lossless-json";
import { request } from "./client";
import type {
  OutputCheckList,
  OutputCheckWrite,
  ReviewDecisionsResponse,
  SubmitReviewDecisionsRequest,
  SubmitReviewDecisionsResponse,
} from "./contract";
import { projectPath } from "./project-path";

export function listReviewDecisions(
  workspaceId: string,
  projectId: string,
  nodeId: string,
) {
  return request<ReviewDecisionsResponse>(
    "GET",
    projectPath(
      workspaceId,
      projectId,
      `/reviews/${encodeURIComponent(nodeId)}/decisions`,
    ),
    { parseJson: parseLosslessJson },
  );
}

/** A reviewer submits changes to one review queue without authoring the Project. */
export function submitReviewDecisions(
  workspaceId: string,
  projectId: string,
  nodeId: string,
  body: SubmitReviewDecisionsRequest,
) {
  return request<SubmitReviewDecisionsResponse>(
    "POST",
    projectPath(
      workspaceId,
      projectId,
      `/reviews/${encodeURIComponent(nodeId)}/decisions`,
    ),
    {
      body,
      parseJson: parseLosslessJson,
      stringifyJson: stringifyLosslessJson,
    },
  );
}

// --- Review: Checked marks -------------------------------------------------

/** One output port of one step: what a Checked mark is about. */
export interface OutputPortAddress {
  nodeId: string;
  port: string;
}

/** The Checked marks on one output port, each naming who checked it. */
export function getOutputChecks(
  workspaceId: string,
  projectId: string,
  output: OutputPortAddress,
  signal?: AbortSignal,
) {
  const query = new URLSearchParams({
    node_id: output.nodeId,
    port: output.port,
  });
  return request<OutputCheckList>(
    "GET",
    `${projectPath(workspaceId, projectId, "/output-checks")}?${query}`,
    { signal },
  );
}

/**
 * Mark items of one output as checked, all at once or not at all. There is no
 * DELETE: an item with `seen_artifact_id: null` removes its mark. An `index:`
 * key needs the `source_sequence_id` of the list it was read on.
 */
export function putOutputChecks(
  workspaceId: string,
  projectId: string,
  output: OutputPortAddress,
  items: readonly OutputCheckWrite[],
  signal?: AbortSignal,
) {
  return request<void>(
    "PUT",
    projectPath(workspaceId, projectId, "/output-checks"),
    {
      body: {
        node_id: output.nodeId,
        port: output.port,
        items,
      },
      signal,
    },
  );
}
