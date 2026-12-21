import { describe, expect, it } from "vitest";

import type { ArtifactPreviewKind } from "@/lib/api";

import {
  FILE_FALLBACK_METADATA,
  resolvePresentationMetadataByKind,
  type ArtifactPresentationMetadata,
} from "./metadata";
import {
  ArtifactPresentationRegistry,
  defaultPresentationRegistry,
} from "./registry";
import type { ArtifactPresentationEntry } from "./types";

const PREVIEW_KINDS = [
  "image",
  "tiff",
  "tiff-window",
  "tiff-text",
  "pdf",
  "table",
  "map",
  "html-page",
  "markdown",
  "text",
  "file",
  "eval-result",
  "eval-summary",
  "eval-comparison",
] as const satisfies readonly ArtifactPreviewKind[];

function metadataOf(
  entry: ArtifactPresentationEntry,
): ArtifactPresentationMetadata {
  const { PaneRenderer: _paneRenderer, ...metadata } = entry;
  return metadata;
}

describe("ArtifactPresentationRegistry", () => {
  it("prefers an exact type key over the preview kind", () => {
    const entry = defaultPresentationRegistry.resolve({
      artifact: {
        artifact_type: "ocr.tiff_text_regions",
        schema_version: 1,
      },
      previewKind: "text",
    });
    expect(entry.id).toBe("tiff-text");
    expect(entry.previewKinds).toContain("tiff-text");
  });

  it("refuses a second registration of the same type key or preview kind", () => {
    const file = {
      ...FILE_FALLBACK_METADATA,
      PaneRenderer: () => null,
    };
    const again = { ...file, id: "other-file" };
    expect(() => new ArtifactPresentationRegistry([file, again], file)).toThrow(
      /previewKind "file"/,
    );
    const typed = {
      ...file,
      id: "typed",
      previewKinds: undefined,
      typeKeys: ["scalar.text@1"],
    };
    const typedAgain = { ...typed, id: "typed-again" };
    expect(
      () => new ArtifactPresentationRegistry([typed, typedAgain], file),
    ).toThrow(/typeKey "scalar.text@1"/);
  });

  it("falls back to the file presentation", () => {
    const entry = defaultPresentationRegistry.resolve({
      artifact: { artifact_type: "unknown.bytes", schema_version: 1 },
      previewKind: null,
    });
    expect(entry.id).toBe("file");
    expect(metadataOf(entry)).toEqual(FILE_FALLBACK_METADATA);
  });

  it("resolves every preview kind to the metadata record for that kind", () => {
    for (const kind of PREVIEW_KINDS) {
      const entry = defaultPresentationRegistry.resolveByPreviewKind(kind);
      expect(metadataOf(entry)).toEqual(
        resolvePresentationMetadataByKind(kind),
      );
    }
  });
});
