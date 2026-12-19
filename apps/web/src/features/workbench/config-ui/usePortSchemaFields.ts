"use client";

import * as React from "react";
import useSWR from "swr";

import { fetchArtifactJsonPayload } from "@/lib/api/artifacts";

import { cardArtifactRefs } from "../artifacts/artifact-card";
import {
  useInstanceOutputs,
  type StoredOutput,
} from "../artifacts/use-graph-outputs";
import {
  parseAnswerFormatPayload,
  type PortSchemaFieldState,
} from "./schema-fields";
import type { PortTableSource, TableColumnFetchScope } from "./table-columns";

/**
 * The field names a format picker offers come from a stored answer format, and
 * a field only knows which input port that format arrives on. The listing is
 * read through the port, exactly as a column listing is: a dropped Library
 * format by its own id, a wired input by the output its producer step stored.
 * Nothing is ever run to fill a picker.
 */

/** The answer-format card's key, so one format is read once per Workspace. */
type AnswerFormatFieldsKey = readonly ["answer-format-fields", string, string];

function loadFormatPayload([
  ,
  workspaceId,
  artifactId,
]: AnswerFormatFieldsKey): Promise<Record<string, unknown>> {
  return fetchArtifactJsonPayload(workspaceId, artifactId);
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

/** A Graph the stored outputs can actually be read from. */
function readableScope(
  scope: TableColumnFetchScope | null,
): TableColumnFetchScope | null {
  return scope && scope.projectId && scope.graphId ? scope : null;
}

/**
 * The field listing of the answer format connected to one input port.
 *
 * Nothing here is required of the field's own value: an unconnected port, a
 * step that has never run, and a failed read all still leave the person
 * typing a field name, which is why each answer carries its own reason.
 */
export function usePortSchemaFields(
  source: PortTableSource | undefined,
  scope: TableColumnFetchScope | null,
): PortSchemaFieldState {
  const scopeForInstances = readableScope(scope);
  const producer =
    source?.kind === "edge" && source.producerResultFingerprint !== null
      ? source
      : null;
  const instanceScope = producer ? scopeForInstances : null;
  // A hook reads every step's output: the key is nulled out instead, so an
  // unconnected port or a Library format asks the server for nothing.
  const instances = useInstanceOutputs({
    workspaceId: scope?.workspaceId ?? "",
    projectId: instanceScope?.projectId ?? null,
    graphId: instanceScope?.graphId ?? null,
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

  const fieldsKey: AnswerFormatFieldsKey | null =
    artifactId && scope
      ? ["answer-format-fields", scope.workspaceId, artifactId]
      : null;
  const { data, error } = useSWR<
    Record<string, unknown>,
    Error,
    AnswerFormatFieldsKey | null
  >(fieldsKey, loadFormatPayload, { revalidateOnFocus: false });

  if (!source || source.kind === "unconnected") {
    return {
      status: "unconnected",
      portLabel: source?.portLabel ?? "answer format",
    };
  }
  const { sourceLabel } = source;
  // Nothing stored to read: the step has not run, the Graph is not saved yet,
  // or there is no Workspace to read the dropped format through.
  if (source.kind === "edge" && !producer) {
    return { status: "not_run", sourceLabel };
  }
  if (source.kind === "origin" && !scope) {
    return { status: "not_run", sourceLabel };
  }
  if (readingStep && instances.error) {
    return {
      status: "error",
      message: instances.error.message,
      sourceLabel,
    };
  }
  if (readingStep && instances.loading) {
    return { status: "loading", sourceLabel };
  }
  if (error) {
    return {
      status: "error",
      message:
        error instanceof Error ? error.message : "Could not load fields.",
      sourceLabel,
    };
  }
  if (data) {
    const fields = parseAnswerFormatPayload(data);
    if (fields === null) {
      return {
        status: "error",
        message: "Could not read fields from this answer format.",
        sourceLabel,
      };
    }
    return { status: "ready", fields, sourceLabel };
  }
  if (!artifactId) {
    return { status: "not_run", sourceLabel };
  }
  return { status: "loading", sourceLabel };
}
