import type { ArtifactRef } from "@/lib/api/contract";
import { cardArtifactRefs } from "../artifacts/artifact-card";
import type { AuthoredGraphDocument } from "../authoring/graph-document";
import type { WorkflowNode } from "../authoring/types";
import type { RoomInstanceState } from "../collaboration/protocol";

export type ProducerStates = Readonly<
  Record<string, Pick<RoomInstanceState, "state" | "last_result_fingerprint">>
>;
type Freshness = "retained" | "fresh" | ProducerStates;

/** A single materialized input from a card origin or a successful upstream run. */
export function singleInputRef(
  port: string,
  producerId: string,
  nodesById: ReadonlyMap<string, WorkflowNode>,
  document: AuthoredGraphDocument,
  freshness: Freshness,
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
  freshness: Freshness,
): ArtifactRef | null {
  if (!upstream) return null;
  const { execution, run } = upstream.data;
  if (run?.status !== "succeeded") return null;
  if (freshness !== "retained" && execution.status !== "succeeded") return null;
  // Room updates can precede the refresh that replaces the execution overlay.
  if (typeof freshness !== "string") {
    const instance = freshness[upstream.id];
    if (instance?.state !== "fresh") return null;
    if (
      instance.last_result_fingerprint !== null &&
      instance.last_result_fingerprint !== run.result_fingerprint
    )
      return null;
  }
  const output = run.outputs.find((candidate) => candidate.port === port);
  const fed = output ? cardArtifactRefs(output.value) : [];
  return fed.length === 1 ? (fed[0] ?? null) : null;
}
