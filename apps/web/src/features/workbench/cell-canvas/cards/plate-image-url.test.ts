import { describe, expect, it } from "vitest";

import {
  artifactInlineContentUrl,
  artifactThumbnailUrl,
} from "@/lib/api/artifacts";
import { pdfPageUrl, pdfPath } from "@/lib/api/pdf";

import type { ArtifactCardSurfaceData } from "../cell-contracts";
import { plateImageUrl } from "./CellArtifactCard";

const thumbnail = artifactThumbnailUrl("ws", "a1", 1024);

function surface(
  overrides: Partial<ArtifactCardSurfaceData>,
): ArtifactCardSurfaceData {
  return {
    kind: "artifact",
    previewKind: "image",
    artifactTypeId: "file.png",
    typeLabel: "PNG",
    imageUrl: thumbnail,
    workspaceId: "ws",
    artifact: {
      artifact_id: "a1",
      artifact_type: "file.png",
      schema_version: 1,
    },
    ...overrides,
  };
}

describe("plateImageUrl", () => {
  it("paints the card plate from its thumbnail", () => {
    expect(plateImageUrl(surface({}), false)).toBe(thumbnail);
  });

  it("zooms into the stored picture in the focus view", () => {
    expect(plateImageUrl(surface({}), true)).toBe(
      artifactInlineContentUrl("ws", "a1"),
    );
  });

  it("zooms into the stored first page of a PDF", () => {
    expect(plateImageUrl(surface({ previewKind: "pdf" }), true)).toBe(
      pdfPageUrl(pdfPath("ws", "a1"), 0),
    );
  });

  it("leaves a sequence to its focused pages", () => {
    expect(plateImageUrl(surface({ itemCount: 3 }), true)).toBe(thumbnail);
  });

  it("keeps the given picture when the surface has no workspace", () => {
    expect(
      plateImageUrl(
        surface({ workspaceId: undefined, artifact: undefined }),
        true,
      ),
    ).toBe(thumbnail);
  });

  it("keeps a TIFF's thumbnail, which has its own focus view", () => {
    expect(plateImageUrl(surface({ previewKind: "tiff" }), true)).toBe(
      thumbnail,
    );
  });
});
