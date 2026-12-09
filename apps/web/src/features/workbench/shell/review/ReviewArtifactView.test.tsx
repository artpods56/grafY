// @vitest-environment jsdom

import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { ArtifactRef } from "@/lib/api";

vi.mock("../../artifacts/artifact-renderers/tiff-text-renderer", () => ({
  TiffTextArtifact: () => <div data-tiff-text-artifact="" />,
}));

import { ReviewArtifactView } from "./ReviewArtifactView";

function regions(): ArtifactRef {
  return {
    artifact_id: "r1",
    artifact_type: "ocr.tiff_text_regions",
    schema_version: 1,
  };
}

describe("ReviewArtifactView", () => {
  it("draws tiff text with the region overlay, not a raw text dump", () => {
    const html = renderToStaticMarkup(
      <ReviewArtifactView
        workspaceId="w"
        artifact={regions()}
        previewKind="tiff-text"
        name="Regions"
      />,
    );
    expect(html).toContain("data-tiff-text-artifact");
    expect(html).toContain('data-review-artifact="tiff-text"');
    expect(html).not.toContain("data-review-text");
  });

  it("keeps the overlay when the type key wins over a text preview kind", () => {
    const html = renderToStaticMarkup(
      <ReviewArtifactView
        workspaceId="w"
        artifact={regions()}
        previewKind="text"
        name="Regions"
      />,
    );
    expect(html).toContain("data-tiff-text-artifact");
    expect(html).toContain('data-review-artifact="text"');
    expect(html).not.toContain("data-review-text");
  });
});
