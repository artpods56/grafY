"use client";

/**
 * What a decision queue reads and writes back.
 *
 * `items` is the table under review: the edge the step reads, resolved to that
 * producer's latest stored output, or the origin (card or cardless) wired
 * straight into the port. `decisionsOrigin` is the origin Save retargets.
 * `resolveDecisionQueuePorts` is pure so both cases are testable apart from the
 * artifact read.
 */

import * as React from "react";

import type { ArtifactRef, SavedGraphOrigin } from "@/lib/api";

import type { WorkflowEdge } from "../../authoring/types";
import { cardArtifactRefs } from "../../artifacts/artifact-card";
import {
  useInstanceOutputs,
  type StoredOutput,
} from "../../artifacts/use-graph-outputs";
import type { RoomInstanceState } from "../../collaboration/protocol";

import {
  DECISION_CANDIDATES_PORT,
  DECISION_DECISIONS_PORT,
  DECISION_ITEMS_PORT,
} from "./stage-sources";
import type { DecisionOriginInput } from "./useDecisionQueueSession";

/** Where an input port gets its artifact from. */
export type DecisionPortSource =
  | { readonly kind: "edge"; readonly nodeId: string; readonly port: string }
  | { readonly kind: "origin"; readonly ref: ArtifactRef };

export interface DecisionQueuePorts {
  readonly items: DecisionPortSource | null;
  /** The optional related-candidates table; null while nothing feeds it. */
  readonly candidates: DecisionPortSource | null;
  readonly decisionsOrigin: DecisionOriginInput | null;
}

/** A disabled edge carries nothing, so an origin behind it still counts. */
function edgeIsEnabled(edge: WorkflowEdge): boolean {
  return edge.data?.enabled !== false;
}

/** The exact artifact an origin holds; a sequence contributes its first. */
function originArtifactRef(origin: SavedGraphOrigin): ArtifactRef | null {
  return cardArtifactRefs(origin.value)[0] ?? null;
}

/** Where one input port reads from: an enabled edge before an origin. */
function portSource(
  nodeId: string,
  port: string,
  edges: readonly WorkflowEdge[],
  origins: readonly SavedGraphOrigin[],
): DecisionPortSource | null {
  const edge = edges.find(
    (entry) =>
      entry.target === nodeId &&
      entry.targetPort === port &&
      edgeIsEnabled(entry),
  );
  if (edge) return { kind: "edge", nodeId: edge.source, port: edge.sourcePort };
  const origin = origins.find(
    (entry) => entry.to_node === nodeId && entry.to_port === port,
  );
  const ref = origin ? originArtifactRef(origin) : null;
  return ref ? { kind: "origin", ref } : null;
}

/**
 * The ports a queue reads. An enabled edge wins over an origin; a port with
 * neither is empty, which is what makes the queue say so.
 */
export function resolveDecisionQueuePorts(input: {
  readonly nodeId: string;
  readonly edges: readonly WorkflowEdge[];
  readonly origins: readonly SavedGraphOrigin[];
}): DecisionQueuePorts {
  const { nodeId, edges, origins } = input;
  const decisionsOrigin = origins.find(
    (origin) =>
      origin.to_node === nodeId && origin.to_port === DECISION_DECISIONS_PORT,
  );
  return {
    items: portSource(nodeId, DECISION_ITEMS_PORT, edges, origins),
    candidates: portSource(nodeId, DECISION_CANDIDATES_PORT, edges, origins),
    decisionsOrigin: decisionsOrigin
      ? {
          id: decisionsOrigin.id,
          artifactRef: originArtifactRef(decisionsOrigin),
        }
      : null,
  };
}

/** The artifact one output port stored; a list contributes its first item. */
function storedRef(
  outputs: readonly StoredOutput[],
  port: string,
): ArtifactRef | null {
  const found = outputs.find((item) => item.port === port);
  if (!found) return null;
  return found.single ?? cardArtifactRefs(found.value)[0] ?? null;
}

export interface DecisionQueueInputs {
  /** The table the queue reviews; null while the step has none. */
  readonly itemsArtifactRef: ArtifactRef | null;
  /** The related-candidates table; null while the port has none. */
  readonly candidatesArtifactRef: ArtifactRef | null;
  /** The origin Save retargets; null while the step has none. */
  readonly decisionsOrigin: DecisionOriginInput | null;
}

/**
 * The queue's inputs for one step. A null `nodeId` (no queue open) reads
 * nothing, so the caller keeps this hook out of every branch.
 */
export function useDecisionQueueInputs(input: {
  readonly workspaceId: string;
  readonly projectId: string | null;
  readonly graphId: string | null;
  readonly refreshToken: number;
  readonly nodeId: string | null;
  readonly edges: readonly WorkflowEdge[];
  readonly origins: readonly SavedGraphOrigin[];
  readonly instanceStates: Readonly<Record<string, RoomInstanceState>>;
}): DecisionQueueInputs {
  const { workspaceId, projectId, graphId, refreshToken, nodeId } = input;
  const ports = React.useMemo(() => {
    if (!nodeId)
      return { items: null, candidates: null, decisionsOrigin: null };
    return resolveDecisionQueuePorts({
      nodeId,
      edges: input.edges,
      origins: input.origins,
    });
  }, [input.edges, input.origins, nodeId]);

  // Only an edge needs a read; an origin already carries its artifact.
  const feed = ports.items?.kind === "edge" ? ports.items : null;
  const producerId = feed?.nodeId ?? "";
  const stored = useInstanceOutputs({
    workspaceId,
    projectId: feed ? projectId : null,
    graphId: feed ? graphId : null,
    nodeId: producerId,
    resultFingerprint: feed
      ? (input.instanceStates[producerId]?.last_result_fingerprint ?? null)
      : null,
    refreshToken,
  });

  const candidatesFeed =
    ports.candidates?.kind === "edge" ? ports.candidates : null;
  const candidatesProducerId = candidatesFeed?.nodeId ?? "";
  const candidatesStored = useInstanceOutputs({
    workspaceId,
    projectId: candidatesFeed ? projectId : null,
    graphId: candidatesFeed ? graphId : null,
    nodeId: candidatesProducerId,
    resultFingerprint: candidatesFeed
      ? (input.instanceStates[candidatesProducerId]?.last_result_fingerprint ??
        null)
      : null,
    refreshToken,
  });

  const originRef = ports.items?.kind === "origin" ? ports.items.ref : null;
  const edgeRef = feed ? storedRef(stored.outputs, feed.port) : null;
  const candidatesOriginRef =
    ports.candidates?.kind === "origin" ? ports.candidates.ref : null;
  const candidatesEdgeRef = candidatesFeed
    ? storedRef(candidatesStored.outputs, candidatesFeed.port)
    : null;
  return React.useMemo<DecisionQueueInputs>(
    () => ({
      itemsArtifactRef: edgeRef ?? originRef,
      candidatesArtifactRef: candidatesEdgeRef ?? candidatesOriginRef,
      decisionsOrigin: ports.decisionsOrigin,
    }),
    [
      candidatesEdgeRef,
      candidatesOriginRef,
      edgeRef,
      originRef,
      ports.decisionsOrigin,
    ],
  );
}
