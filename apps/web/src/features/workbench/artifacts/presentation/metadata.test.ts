import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import type { ArtifactPreviewKind } from "@/lib/api";

import {
  DEFAULT_ARTIFACT_CARD_WIDTH,
  DEFAULT_ARTIFACT_MAP_BODY_HEIGHT,
  DEFAULT_ARTIFACT_MAP_CARD_WIDTH,
  DEFAULT_ARTIFACT_TABLE_BODY_HEIGHT,
  DEFAULT_ARTIFACT_TABLE_CARD_WIDTH,
} from "../artifact-card";
import {
  ARTIFACT_PRESENTATION_METADATA,
  FILE_FALLBACK_METADATA,
  REVIEWABLE_PREVIEW_KINDS,
  resolvePresentationMetadata,
  resolvePresentationMetadataByKind,
  type ArtifactCardLayoutPolicy,
  type SelectionLinkCapability,
} from "./metadata";

/**
 * Body height the cell adapter used for every kind other than a table, an eval
 * summary or comparison, or a map.
 */
const GENERIC_CARD_BODY_HEIGHT = 150;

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

type MissingPreviewKind = Exclude<
  ArtifactPreviewKind,
  (typeof PREVIEW_KINDS)[number]
>;
const PREVIEW_KINDS_ARE_EXHAUSTIVE: MissingPreviewKind extends never
  ? true
  : never = true;

const NO_LINKS: SelectionLinkCapability = { source: false, effects: [] };
const TABLE_LINKS: SelectionLinkCapability = {
  source: true,
  effects: ["filter", "highlight"],
};
const MAP_LINKS: SelectionLinkCapability = {
  source: true,
  effects: ["focus", "filter", "highlight"],
};

interface ExpectedPolicy {
  readonly cardLayout: ArtifactCardLayoutPolicy;
  readonly selectionLinks: SelectionLinkCapability;
  readonly reviewable: boolean;
}

const GENERIC_LAYOUT: ArtifactCardLayoutPolicy = {
  defaultWidth: DEFAULT_ARTIFACT_CARD_WIDTH,
  defaultHeight: GENERIC_CARD_BODY_HEIGHT,
  isPictureSized: false,
  isFullBleed: false,
  isStackable: false,
};

const STACKED_PICTURE_LAYOUT: ArtifactCardLayoutPolicy = {
  defaultWidth: DEFAULT_ARTIFACT_CARD_WIDTH,
  defaultHeight: GENERIC_CARD_BODY_HEIGHT,
  isPictureSized: true,
  isFullBleed: true,
  isStackable: true,
};

const TABLE_LAYOUT: ArtifactCardLayoutPolicy = {
  defaultWidth: DEFAULT_ARTIFACT_TABLE_CARD_WIDTH,
  defaultHeight: DEFAULT_ARTIFACT_TABLE_BODY_HEIGHT,
  isPictureSized: false,
  isFullBleed: false,
  isStackable: false,
};

const EXPECTED = {
  image: {
    cardLayout: STACKED_PICTURE_LAYOUT,
    selectionLinks: NO_LINKS,
    reviewable: true,
  },
  pdf: {
    cardLayout: STACKED_PICTURE_LAYOUT,
    selectionLinks: NO_LINKS,
    reviewable: true,
  },
  tiff: {
    cardLayout: STACKED_PICTURE_LAYOUT,
    selectionLinks: NO_LINKS,
    reviewable: true,
  },
  "tiff-window": {
    cardLayout: STACKED_PICTURE_LAYOUT,
    selectionLinks: NO_LINKS,
    reviewable: true,
  },
  "tiff-text": {
    cardLayout: {
      defaultWidth: DEFAULT_ARTIFACT_CARD_WIDTH,
      defaultHeight: GENERIC_CARD_BODY_HEIGHT,
      isPictureSized: true,
      isFullBleed: true,
      isStackable: false,
    },
    selectionLinks: NO_LINKS,
    reviewable: true,
  },
  table: {
    cardLayout: TABLE_LAYOUT,
    selectionLinks: TABLE_LINKS,
    reviewable: true,
  },
  map: {
    cardLayout: {
      defaultWidth: DEFAULT_ARTIFACT_MAP_CARD_WIDTH,
      defaultHeight: DEFAULT_ARTIFACT_MAP_BODY_HEIGHT,
      isPictureSized: false,
      isFullBleed: true,
      isStackable: false,
    },
    selectionLinks: MAP_LINKS,
    reviewable: false,
  },
  text: {
    cardLayout: GENERIC_LAYOUT,
    selectionLinks: NO_LINKS,
    reviewable: true,
  },
  markdown: {
    cardLayout: GENERIC_LAYOUT,
    selectionLinks: NO_LINKS,
    reviewable: true,
  },
  "html-page": {
    cardLayout: GENERIC_LAYOUT,
    selectionLinks: NO_LINKS,
    reviewable: false,
  },
  "eval-summary": {
    cardLayout: TABLE_LAYOUT,
    selectionLinks: NO_LINKS,
    reviewable: false,
  },
  "eval-comparison": {
    cardLayout: TABLE_LAYOUT,
    selectionLinks: NO_LINKS,
    reviewable: false,
  },
  "eval-result": {
    cardLayout: GENERIC_LAYOUT,
    selectionLinks: NO_LINKS,
    reviewable: false,
  },
  file: {
    cardLayout: GENERIC_LAYOUT,
    selectionLinks: NO_LINKS,
    reviewable: false,
  },
} satisfies Record<ArtifactPreviewKind, ExpectedPolicy>;

/** The generated `ArtifactPreviewKind` union, read so a new kind fails this file. */
function contractPreviewKinds(): readonly string[] {
  const source = readFileSync(
    path.resolve(__dirname, "../../../../lib/api/generated/grafy.ts"),
    "utf8",
  );
  const match = source.match(/readonly ArtifactPreviewKind:\s*([^;]+);/);
  if (!match?.[1]) {
    throw new Error(
      "ArtifactPreviewKind union not found in generated grafy.ts",
    );
  }
  return match[1]
    .split("|")
    .map((part) => part.trim().replaceAll('"', ""))
    .filter((part) => part.length > 0);
}

describe("artifact presentation metadata", () => {
  it("resolves every ArtifactPreviewKind, with file as the fallback", () => {
    expect(PREVIEW_KINDS_ARE_EXHAUSTIVE).toBe(true);
    expect([...contractPreviewKinds()].sort()).toEqual(
      [...PREVIEW_KINDS].sort(),
    );

    for (const kind of PREVIEW_KINDS) {
      const resolved = resolvePresentationMetadataByKind(kind);
      const expected = EXPECTED[kind];
      expect(resolved.cardLayout, kind).toEqual(expected.cardLayout);
      expect(resolved.selectionLinks, kind).toEqual(expected.selectionLinks);
      expect(resolved.reviewable, kind).toBe(expected.reviewable);
      if (kind === "file") {
        expect(resolved).toBe(FILE_FALLBACK_METADATA);
      } else {
        expect(resolved, kind).not.toBe(FILE_FALLBACK_METADATA);
        expect(resolved.previewKinds, kind).toContain(kind);
      }
    }

    expect(resolvePresentationMetadataByKind("image")).toBe(
      resolvePresentationMetadataByKind("pdf"),
    );
    expect(resolvePresentationMetadataByKind("text")).toBe(
      resolvePresentationMetadataByKind("markdown"),
    );
    expect(resolvePresentationMetadataByKind("eval-summary")).toBe(
      resolvePresentationMetadataByKind("eval-comparison"),
    );
    expect(resolvePresentationMetadataByKind("tiff")).not.toBe(
      resolvePresentationMetadataByKind("tiff-text"),
    );
    expect(REVIEWABLE_PREVIEW_KINDS).toEqual(
      new Set<ArtifactPreviewKind>([
        "image",
        "pdf",
        "tiff",
        "tiff-window",
        "tiff-text",
        "table",
        "text",
        "markdown",
      ]),
    );
  });

  it("prefers a registered type key over the preview kind", () => {
    expect(
      resolvePresentationMetadata({
        artifact: { artifact_type: "table.data", schema_version: 1 },
        previewKind: "markdown",
      }),
    ).toBe(resolvePresentationMetadataByKind("table"));

    expect(
      resolvePresentationMetadata({
        artifact: { artifact_type: "ocr.tiff_text_regions", schema_version: 1 },
        previewKind: "text",
      }),
    ).toBe(resolvePresentationMetadataByKind("tiff-text"));

    expect(
      resolvePresentationMetadata({
        artifact: {
          artifact_type: "ocr.tiff_recognized_text",
          schema_version: 1,
        },
        previewKind: "image",
      }),
    ).toBe(resolvePresentationMetadataByKind("tiff-text"));

    expect(
      resolvePresentationMetadata({
        artifact: { artifact_type: "scalar.text", schema_version: 1 },
        previewKind: "table",
      }),
    ).toBe(resolvePresentationMetadataByKind("text"));

    expect(
      resolvePresentationMetadata({
        artifact: { artifact_type: "table.data", schema_version: 1 },
      }).id,
    ).toBe("table");

    expect(
      resolvePresentationMetadata({
        artifact: { artifact_type: "table.data", schema_version: 2 },
        previewKind: "map",
      }),
    ).toBe(resolvePresentationMetadataByKind("map"));

    expect(
      resolvePresentationMetadata({
        artifact: { artifact_type: "json.raw", schema_version: 1 },
        previewKind: "text",
      }),
    ).toBe(resolvePresentationMetadataByKind("text"));

    expect(resolvePresentationMetadata({})).toBe(FILE_FALLBACK_METADATA);
    expect(resolvePresentationMetadata({ previewKind: null })).toBe(
      FILE_FALLBACK_METADATA,
    );
    expect(
      resolvePresentationMetadata({ artifact: null, previewKind: "file" }),
    ).toBe(FILE_FALLBACK_METADATA);
  });

  it("registers each preview kind and type key once", () => {
    const kinds = new Map<string, string>();
    const typeKeys = new Map<string, string>();
    for (const entry of ARTIFACT_PRESENTATION_METADATA) {
      for (const kind of entry.previewKinds ?? []) {
        const previous = kinds.get(kind);
        expect(
          previous,
          `${kind} is also registered on ${previous}`,
        ).toBeUndefined();
        kinds.set(kind, entry.id);
      }
      for (const typeKey of entry.typeKeys ?? []) {
        const previous = typeKeys.get(typeKey);
        expect(
          previous,
          `${typeKey} is also registered on ${previous}`,
        ).toBeUndefined();
        typeKeys.set(typeKey, entry.id);
      }
    }
    expect(kinds.get("file")).toBe(FILE_FALLBACK_METADATA.id);
    for (const kind of PREVIEW_KINDS) {
      expect(kinds.has(kind), kind).toBe(true);
    }
    expect(typeKeys.get("table.data@1")).toBe("table");
    expect(typeKeys.get("json.schema@1")).toBe("schema");
    expect(typeKeys.get("ocr.tiff_text_regions@1")).toBe("tiff-text");
    expect(typeKeys.get("ocr.tiff_recognized_text@1")).toBe("tiff-text");
  });
});
