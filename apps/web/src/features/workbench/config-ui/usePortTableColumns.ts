"use client";

import * as React from "react";
import useSWR from "swr";

import { type TableSchema } from "@/lib/api";
import { getArtifactTableSchema } from "@/lib/api/artifacts";

import { cardArtifactRefs } from "../artifacts/artifact-card";
import {
  useInstanceOutputs,
  type StoredOutput,
} from "../artifacts/use-graph-outputs";
import { loadReviewSample } from "./review-sample";
import type {
  PortTableColumnState,
  PortTableSource,
  TableColumnFetchScope,
} from "./table-columns";

/**
 * The columns a column picker offers come from a stored table, and a field only
 * knows which input port that table arrives on. So the listing is read through
 * the port: a dropped Library table by its own id, a wired input by the output
 * its producer step stored.
 */

/** The table card's key, so one table's shape is read once per Workspace. */
type TableArtifactSchemaKey = readonly [
  "table-artifact-schema",
  string,
  string,
];

function loadTableSchema([
  ,
  workspaceId,
  artifactId,
]: TableArtifactSchemaKey): Promise<TableSchema> {
  return getArtifactTableSchema(workspaceId, artifactId);
}

const NO_OUTPUTS: readonly StoredOutput[] = [];

/** The artifact one output port stored, or null when it stored nothing. */
function storedArtifactId(
  outputs: readonly StoredOutput[],
  port: string,
): string | null {
  const found = outputs.find((output) => output.port === port);
  if (!found) return null;
  return (
    found.single?.artifact_id ??
    cardArtifactRefs(found.value)[0]?.artifact_id ??
    null
  );
}

/** A saved Project: only that has stored outputs to read. */
function readableScope(
  scope: TableColumnFetchScope | null,
): TableColumnFetchScope | null {
  return scope?.projectId ? scope : null;
}

/**
 * The column listing of the table connected to one input port.
 *
 * Nothing here is required of the field's own value: an unconnected port, a step
 * that has never run, and a failed read all still leave the person typing a
 * column name, which is why each answer carries its own reason.
 */
export function usePortTableColumns(
  source: PortTableSource | undefined,
  scope: TableColumnFetchScope | null,
  sampleForReview = false,
): PortTableColumnState {
  const declared = source?.kind === "declared" ? source : null;
  const scopeForInstances = readableScope(scope);
  const producer =
    source?.kind === "edge" && source.producerResultFingerprint !== null
      ? source
      : null;
  const instanceScope = producer ? scopeForInstances : null;
  // A hook reads every step's output: the key is nulled out instead, so an
  // unconnected port or a Library table asks the server for nothing.
  const instances = useInstanceOutputs({
    workspaceId: scope?.workspaceId ?? "",
    projectId: instanceScope?.projectId ?? null,
    nodeId: producer?.producerNodeId ?? "",
    resultFingerprint: producer?.producerResultFingerprint ?? null,
    refreshToken: scope?.refreshToken ?? 0,
  });
  const readingStep = instanceScope !== null;
  const outputs = readingStep ? instances.outputs : NO_OUTPUTS;

  const artifactId = React.useMemo(() => {
    if (!source) return null;
    if (source.kind === "origin") return source.artifactId;
    if (source.kind === "edge") {
      return storedArtifactId(outputs, source.producerPort);
    }
    return null;
  }, [source, outputs]);

  const schemaKey: TableArtifactSchemaKey | null =
    artifactId && scope
      ? ["table-artifact-schema", scope.workspaceId, artifactId]
      : null;
  const { data, error } = useSWR<
    TableSchema,
    Error,
    TableArtifactSchemaKey | null
  >(schemaKey, loadTableSchema, { revalidateOnFocus: false });

  const sample = useSWR(
    sampleForReview && data && scope && artifactId
      ? (["review-key-sample", scope.workspaceId, artifactId, data] as const)
      : null,
    ([, workspaceId, id, schema]) => loadReviewSample(workspaceId, id, schema),
    { revalidateOnFocus: false },
  );

  if (declared) {
    return {
      status: "ready",
      columns: declared.columns,
      sourceLabel: declared.sourceLabel,
    };
  }
  if (!source || source.kind === "unconnected") {
    return { status: "unconnected", portLabel: source?.portLabel ?? "table" };
  }
  const { sourceLabel } = source;
  // Nothing stored to read: the step has not run, the Project is not saved yet,
  // or there is no Workspace to read the dropped table through.
  if (source.kind === "edge" && !producer) {
    return { status: "not_run", sourceLabel };
  }
  if (source.kind === "origin" && !scope) {
    return { status: "not_run", sourceLabel };
  }
  if (error) {
    return {
      status: "error",
      message:
        error instanceof Error ? error.message : "Could not load columns.",
      sourceLabel,
    };
  }
  if (data && !sample.isLoading)
    return {
      status: "ready",
      columns: data.columns,
      sourceLabel,
      sampleRows: sample.data,
    };
  if (!artifactId) {
    if (instances.error) {
      return {
        status: "error",
        message: instances.error.message,
        sourceLabel,
      };
    }
    return {
      status: readingStep && instances.loading ? "loading" : "not_run",
      sourceLabel,
    };
  }
  return { status: "loading", sourceLabel };
}
