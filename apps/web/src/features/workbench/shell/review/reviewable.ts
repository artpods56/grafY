import type { ArtifactTypeSpec } from "@/lib/api";

import { artifactTypeFor } from "../../artifacts/artifact-card";

/**
 * Which outputs Review reads (§8.1): the kinds a person reads page by page —
 * text, tables, scans and pictures. Maps, files, web pages and evaluation
 * results keep the card's reveal or place.
 */
const REVIEWABLE_KINDS: ReadonlySet<string> = new Set([
  "text",
  "markdown",
  "table",
  "tiff-text",
  "image",
  "tiff",
  "pdf",
]);

export interface TypeIdentity {
  readonly id: string;
  readonly schema_version: number;
}

/** `scalar.text@1` → its identity; null when the key is not one. */
export function parseTypeKey(
  key: string | null | undefined,
): TypeIdentity | null {
  if (!key) return null;
  const at = key.lastIndexOf("@");
  if (at <= 0) return null;
  const version = Number(key.slice(at + 1));
  if (!Number.isInteger(version)) return null;
  return { id: key.slice(0, at), schema_version: version };
}

/** The catalog's preview kind for a type; null when the catalog does not list it. */
export function previewKindOfType(
  type: TypeIdentity | null,
  artifactTypes: readonly ArtifactTypeSpec[],
): string | null {
  if (!type) return null;
  return (
    artifactTypeFor(
      { artifact_type: type.id, schema_version: type.schema_version },
      artifactTypes,
    )?.preview_kind ?? null
  );
}

/** Whether an output of this type opens Review. */
export function isReviewableType(
  type: TypeIdentity | null,
  artifactTypes: readonly ArtifactTypeSpec[],
): boolean {
  const kind = previewKindOfType(type, artifactTypes);
  return kind !== null && REVIEWABLE_KINDS.has(kind);
}

/** One output of the Graph that Review can read. */
export interface ReviewableOutput {
  readonly nodeId: string;
  readonly port: string;
  readonly stepTitle: string;
  readonly outputTitle: string;
}

export interface ReviewableStep {
  readonly id: string;
  readonly title: string;
  /** Artifact outputs with their resolved type (engines' service ports left out). */
  readonly outputs: readonly {
    readonly name: string;
    readonly title: string;
    readonly type: TypeIdentity | null;
  }[];
}

/**
 * The Graph's reviewable outputs in Steps order (`steps` comes ordered): the
 * output picker's rows, and where the mode switch lands with nothing reviewed
 * yet (§8.1).
 */
export function reviewableOutputs(
  steps: readonly ReviewableStep[],
  artifactTypes: readonly ArtifactTypeSpec[],
): ReviewableOutput[] {
  return steps.flatMap((step) =>
    step.outputs
      .filter((output) => isReviewableType(output.type, artifactTypes))
      .map((output) => ({
        nodeId: step.id,
        port: output.name,
        stepTitle: step.title,
        outputTitle: output.title,
      })),
  );
}

/**
 * Where the mode switch, Alt+R and the phone's Review tab go (§8.1): the last
 * output reviewed in this Graph while it is still there, else the first
 * reviewable output that has something stored, else the first reviewable one.
 * Null when the Graph has none: Review then shows "Nothing to review yet."
 */
export function defaultReviewTarget(
  outputs: readonly ReviewableOutput[],
  last: { readonly nodeId: string; readonly port: string } | null,
  hasStored: (nodeId: string) => boolean,
): ReviewableOutput | null {
  if (last) {
    const found = outputs.find(
      (output) => output.nodeId === last.nodeId && output.port === last.port,
    );
    if (found) return found;
  }
  return (
    outputs.find((output) => hasStored(output.nodeId)) ?? outputs[0] ?? null
  );
}
