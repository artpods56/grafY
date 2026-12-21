import type { ArtifactRef } from "@/lib/api/contract";
import { cardArtifactRefs } from "../artifacts/artifact-card";
import type { AuthoredGraphDocument } from "../authoring/graph-document";
import type { WorkflowNode } from "../authoring/types";
/** A single materialized input from a card origin or a successful upstream run. */
export function singleInputRef(
  port: string,
  producerId: string,
  nodesById: ReadonlyMap<string, WorkflowNode>,
  document: AuthoredGraphDocument,
  freshness: "fresh" | "retained",
): ArtifactRef | null {
  const origin = document.origins.find(
    (item) => item.to_node === producerId && item.to_port === port,
  );
  if (origin) {
    const fed = cardArtifactRefs(origin.value);
    return fed.length === 1 ? (fed[0] ?? null) : null;
  }
  const edge = document.edges.find(
    (item) =>
      item.to_node === producerId &&
      item.to_port === port &&
      item.enabled !== false,
  );
  if (!edge) return null;
  return singleOutputRef(
    nodesById.get(edge.from_node),
    edge.from_port,
    freshness,
  );
}

export function singleOutputRef(
  upstream: WorkflowNode | undefined,
  port: string,
  freshness: "fresh" | "retained",
): ArtifactRef | null {
  if (freshness === "fresh" && upstream?.data.execution.status !== "succeeded")
    return null;
  const run = upstream?.data.run;
  const output =
    run?.status === "succeeded"
      ? run.outputs.find((candidate) => candidate.port === port)
      : undefined;
  const fed = output ? cardArtifactRefs(output.value) : [];
  return fed.length === 1 ? (fed[0] ?? null) : null;
}
