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
import { getInstanceResult } from "@/lib/api/runs";

/**
 * The stored outputs of the canvas's step instances, each read on its own key.
 * `refreshToken` is the room's `instancesRevision`: each bump re-reads.
 */

export type InstanceResultKey = readonly [
  "instance-result",
  string,
  string,
  string,
  readonly string[],
];

async function loadInstanceResult([
  ,
  workspaceId,
  projectId,
  nodeId,
  callPath,
]: InstanceResultKey): Promise<InstanceResult> {
  return getInstanceResult(workspaceId, projectId, {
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

const ON_CANVAS: readonly string[] = [];

/**
 * The unmapped instance of each step at one call path. The empty path is the
 * canvas itself; a longer one is what one call of a Graph computed.
 */
export function instancesByNode(
  list: InstanceStateList,
  callPath: readonly string[] = ON_CANVAS,
): ReadonlyMap<string, InstanceState> {
  const out = new Map<string, InstanceState>();
  for (const instance of list.instances) {
    const { node_id, call_path, map_index } = instance.key;
    if (map_index != null || !samePath(call_path, callPath)) continue;
    out.set(node_id, instance);
  }
  return out;
}

function samePath(left: readonly string[], right: readonly string[]): boolean {
  return (
    left.length === right.length &&
    left.every((nodeId, index) => nodeId === right[index])
  );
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
  nodeId,
  callPath = ON_CANVAS,
  resultFingerprint,
  refreshToken,
}: {
  readonly workspaceId: string;
  readonly projectId: string | null;
  readonly nodeId: string;
  /** The calls to read it under; the canvas itself when left out. */
  readonly callPath?: readonly string[];
  /** The stored output's fingerprint; null when the step stored nothing. */
  readonly resultFingerprint: string | null;
  readonly refreshToken: number;
}): InstanceOutputs {
  const key: InstanceResultKey | null =
    projectId && resultFingerprint
      ? ["instance-result", workspaceId, projectId, nodeId, callPath]
      : null;
  const { data, error, isLoading, mutate } = useSWR<
    InstanceResult,
    Error,
    InstanceResultKey | null
  >(key, loadInstanceResult, { keepPreviousData: true });
  const refresh = React.useCallback(() => void mutate(), [mutate]);
  useRefreshOn(refreshToken, refresh);
  const readKey = data?.instance?.key;
  const matchesTarget =
    key !== null &&
    data !== undefined &&
    (readKey === undefined ||
      (readKey.node_id === nodeId && samePath(readKey.call_path, callPath)));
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
