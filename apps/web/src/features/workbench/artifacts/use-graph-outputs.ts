"use client";

import * as React from "react";
import useSWR from "swr";

import {
  type ArtifactOutputValue,
  type ArtifactRef,
  type InstanceResult,
  type InstanceState,
  type InstanceStateList,
} from "@/lib/api";
import { getInstanceResult, listGraphInstances } from "@/lib/api/runs";

/**
 * The stored outputs of one Graph's step instances (§7.5 Data), read the way
 * the old Generated drawer read them: the instance list once, and each
 * instance's stored output on its own key. The SWR keys are unchanged
 * (`graph-instances`, `instance-result`), so a refresh elsewhere still reaches
 * them. `refreshToken` is the room's `instancesRevision`: each bump re-reads.
 */

export type GraphInstancesKey = readonly [
  "graph-instances",
  string,
  string,
  string,
];

export type InstanceResultKey = readonly [
  "instance-result",
  string,
  string,
  string,
  string,
  readonly string[],
];

async function loadInstances([
  ,
  workspaceId,
  projectId,
  graphId,
]: GraphInstancesKey): Promise<InstanceStateList> {
  return listGraphInstances(workspaceId, projectId, graphId);
}

async function loadInstanceResult([
  ,
  workspaceId,
  projectId,
  graphId,
  nodeId,
  callPath,
]: InstanceResultKey): Promise<InstanceResult> {
  return getInstanceResult(workspaceId, projectId, {
    graph_id: graphId,
    node_id: nodeId,
    call_path: callPath,
  });
}

/** Calls `refresh` each time `token` changes after the first render. */
function useRefreshOn(token: number, refresh: () => void): void {
  const previous = React.useRef(token);
  React.useEffect(() => {
    if (previous.current === token) return;
    previous.current = token;
    refresh();
  }, [token, refresh]);
}

export interface GraphInstances {
  /** The open Graph's own instances (call path empty), by step id. */
  readonly byNode: ReadonlyMap<string, InstanceState>;
  readonly loading: boolean;
  readonly error: Error | null;
  readonly refresh: () => void;
}

const NO_INSTANCES: ReadonlyMap<string, InstanceState> = new Map();

/** The open Graph's step instances, refreshed on every `refreshToken` bump. */
export function useGraphInstances({
  workspaceId,
  projectId,
  graphId,
  refreshToken,
}: {
  readonly workspaceId: string;
  readonly projectId: string | null;
  readonly graphId: string | null;
  readonly refreshToken: number;
}): GraphInstances {
  const key: GraphInstancesKey | null =
    projectId && graphId
      ? ["graph-instances", workspaceId, projectId, graphId]
      : null;
  const { data, error, isLoading, mutate } = useSWR<
    InstanceStateList,
    Error,
    GraphInstancesKey | null
  >(key, loadInstances, { keepPreviousData: true });
  const refresh = React.useCallback(() => void mutate(), [mutate]);
  useRefreshOn(refreshToken, refresh);
  const byNode = React.useMemo(
    () => (data ? instancesByNode(data) : NO_INSTANCES),
    [data],
  );
  return { byNode, loading: isLoading, error: error ?? null, refresh };
}

/** The Graph's own (uncalled, unmapped) instance of each step. */
export function instancesByNode(
  list: InstanceStateList,
): ReadonlyMap<string, InstanceState> {
  const out = new Map<string, InstanceState>();
  for (const instance of list.instances) {
    const { node_id, call_path, map_index } = instance.key;
    if ((call_path ?? []).length > 0 || map_index != null) continue;
    out.set(node_id, instance);
  }
  return out;
}

/** One output port's stored value, as an output row shows it. */
export interface StoredOutput {
  readonly port: string;
  readonly value: ArtifactOutputValue;
  readonly artifactType: string;
  readonly schemaVersion: number;
  /** Items in a list output; 1 for a single one. */
  readonly count: number;
  readonly isList: boolean;
  /** The one artifact of a single output; null for a list. */
  readonly single: ArtifactRef | null;
}

/** Each output port of a stored output, in the order the server lists them. */
export function storedOutputs(result: InstanceResult): StoredOutput[] {
  const outputs = result.outputs;
  if (!outputs) return [];
  return Object.entries(outputs).map(([port, value]) => {
    const isList = "item_refs" in value;
    return {
      port,
      value,
      artifactType: value.artifact_type,
      schemaVersion: value.schema_version,
      count: isList ? value.item_refs.length : 1,
      isList,
      single: isList ? null : value,
    };
  });
}

export interface InstanceOutputs {
  readonly outputs: readonly StoredOutput[];
  readonly createdAt: string | null;
  readonly loading: boolean;
  readonly error: Error | null;
}

/**
 * What one step instance stored. Null `instance` (nothing stored yet) reads
 * nothing. The key is the instance address, so a newer output replaces the
 * rows only once it has been read (the previous rows stay meanwhile).
 */
export function useInstanceOutputs({
  workspaceId,
  projectId,
  graphId,
  nodeId,
  resultFingerprint,
  refreshToken,
}: {
  readonly workspaceId: string;
  readonly projectId: string | null;
  readonly graphId: string | null;
  readonly nodeId: string;
  /** The stored output's fingerprint; null when the step stored nothing. */
  readonly resultFingerprint: string | null;
  readonly refreshToken: number;
}): InstanceOutputs {
  const key: InstanceResultKey | null =
    projectId && graphId && resultFingerprint
      ? ["instance-result", workspaceId, projectId, graphId, nodeId, []]
      : null;
  const { data, error, isLoading, mutate } = useSWR<
    InstanceResult,
    Error,
    InstanceResultKey | null
  >(key, loadInstanceResult, { keepPreviousData: true });
  const refresh = React.useCallback(() => void mutate(), [mutate]);
  useRefreshOn(refreshToken, refresh);
  const stored = key !== null;
  const matchesTarget =
    stored &&
    data !== undefined &&
    (data.instance?.key === undefined ||
      (data.instance.key.graph_id === graphId &&
        data.instance.key.node_id === nodeId));
  const outputs = React.useMemo(
    () => (matchesTarget ? storedOutputs(data) : []),
    [data, matchesTarget],
  );
  return {
    outputs,
    createdAt: (matchesTarget && data.created_at) || null,
    loading: isLoading,
    error: error ?? null,
  };
}
