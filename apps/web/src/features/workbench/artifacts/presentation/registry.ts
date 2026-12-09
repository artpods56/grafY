import type { ArtifactPreviewKind, ArtifactRef } from "@/lib/api";

import { artifactTypeKey } from "../artifact-type-key";
import { DEFAULT_PRESENTATION_ENTRIES, FILE_FALLBACK_ENTRY } from "./entries";
import type { ArtifactPresentationEntry } from "./types";

/**
 * Which presentation draws an artifact.
 *
 * An exact `id@version` wins over the preview kind, and anything still
 * unmatched uses the file fallback. Registering the same type key or preview
 * kind twice is a mistake in the table, so the constructor refuses it.
 */
export class ArtifactPresentationRegistry {
  private readonly byTypeKey = new Map<string, ArtifactPresentationEntry>();
  private readonly byPreviewKind = new Map<
    ArtifactPreviewKind,
    ArtifactPresentationEntry
  >();
  private readonly fallback: ArtifactPresentationEntry;

  constructor(
    entries: readonly ArtifactPresentationEntry[],
    fallback: ArtifactPresentationEntry = FILE_FALLBACK_ENTRY,
  ) {
    this.fallback = fallback;
    for (const entry of entries) {
      for (const key of entry.typeKeys ?? []) {
        const existing = this.byTypeKey.get(key);
        if (existing) {
          throw new Error(
            `Duplicate presentation registration for typeKey "${key}" (${existing.id} and ${entry.id})`,
          );
        }
        this.byTypeKey.set(key, entry);
      }
      for (const kind of entry.previewKinds ?? []) {
        const existing = this.byPreviewKind.get(kind);
        if (existing) {
          throw new Error(
            `Duplicate presentation registration for previewKind "${kind}" (${existing.id} and ${entry.id})`,
          );
        }
        this.byPreviewKind.set(kind, entry);
      }
    }
  }

  /** `typeKey`, then `previewKind`, then the file fallback. */
  resolve(input: {
    readonly artifact?: Pick<
      ArtifactRef,
      "artifact_type" | "schema_version"
    > | null;
    readonly previewKind?: ArtifactPreviewKind | null;
  }): ArtifactPresentationEntry {
    if (input.artifact) {
      const key = artifactTypeKey({
        id: input.artifact.artifact_type,
        schema_version: input.artifact.schema_version,
      });
      const exact = this.byTypeKey.get(key);
      if (exact) return exact;
    }
    if (input.previewKind) {
      const byKind = this.byPreviewKind.get(input.previewKind);
      if (byKind) return byKind;
    }
    return this.fallback;
  }

  resolveByPreviewKind(
    previewKind: ArtifactPreviewKind,
  ): ArtifactPresentationEntry {
    return this.byPreviewKind.get(previewKind) ?? this.fallback;
  }
}

export const defaultPresentationRegistry = new ArtifactPresentationRegistry(
  DEFAULT_PRESENTATION_ENTRIES,
  FILE_FALLBACK_ENTRY,
);
