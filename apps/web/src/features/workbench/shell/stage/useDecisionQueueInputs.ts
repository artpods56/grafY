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

import type { ArtifactRef, CanvasOrigin } from "@/lib/api";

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
function originArtifactRef(origin: CanvasOrigin): ArtifactRef | null {
  return cardArtifactRefs(origin.value)[0] ?? null;
}

/** Where one input port reads from: an enabled edge before an origin. */
function portSource(
  nodeId: string,
  port: string,
  edges: readonly WorkflowEdge[],
  origins: readonly CanvasOrigin[],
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
  readonly origins: readonly CanvasOrigin[];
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

export interface PendingReviewInput {
  readonly nodeId: string;
  readonly state: "waiting" | "loading" | "error";
}

export interface DecisionQueueInputs {
  readonly pendingInput: PendingReviewInput | null;
  /** The table the queue reviews; null while the step has none. */
  readonly itemsArtifactRef: ArtifactRef | null;
  /** The related-candidates table; null while the port has none. */
  readonly candidatesArtifactRef: ArtifactRef | null;
  /** The origin Save retargets; null while the step has none. */
  readonly decisionsOrigin: DecisionOriginInput | null;
}

interface QueueInputContext {
  readonly workspaceId: string;
  readonly projectId: string | null;
  readonly refreshToken: number;
  readonly nodeId: string | null;
  readonly edges: readonly WorkflowEdge[];
  readonly origins: readonly CanvasOrigin[];
  readonly instanceStates: Readonly<Record<string, RoomInstanceState>>;
}

function useReviewPort(
  source: DecisionPortSource | null,
  context: QueueInputContext,
): { ref: ArtifactRef | null; pending: PendingReviewInput | null } {
  const nodeId = source?.kind === "edge" ? source.nodeId : "";
  const resultFingerprint =
    context.instanceStates[nodeId]?.last_result_fingerprint ?? null;
  const stored = useInstanceOutputs({
    workspaceId: context.workspaceId,
    projectId: nodeId ? context.projectId : null,
    nodeId,
    resultFingerprint,
    refreshToken: context.refreshToken,
  });
  if (!source) return { ref: null, pending: null };
  if (source.kind === "origin") return { ref: source.ref, pending: null };
  const ref = storedRef(stored.outputs, source.port);
  if (ref) return { ref, pending: null };
  // Once a result exists, a missing port or failed read is not a first run.
  const state = stored.loading
    ? "loading"
    : stored.error || resultFingerprint
      ? "error"
      : "waiting";
  return { ref: null, pending: { nodeId, state } };
}

/**
 * The queue's inputs for one step. A null `nodeId` (no queue open) reads
 * nothing, so the caller keeps this hook out of every branch.
 */
export function useDecisionQueueInputs(
  input: QueueInputContext,
): DecisionQueueInputs {
  const { nodeId } = input;
  const ports = React.useMemo(() => {
    if (!nodeId)
      return { items: null, candidates: null, decisionsOrigin: null };
    return resolveDecisionQueuePorts({
      nodeId,
      edges: input.edges,
      origins: input.origins,
    });
  }, [input.edges, input.origins, nodeId]);

  const items = useReviewPort(ports.items, input);
  const candidates = useReviewPort(ports.candidates, input);
  return {
    itemsArtifactRef: items.ref,
    candidatesArtifactRef: candidates.ref,
    decisionsOrigin: ports.decisionsOrigin,
    pendingInput: items.ref ? candidates.pending : items.pending,
  };
}
