/**
 * Presentation policy for an artifact card: the size it opens at, whether the
 * picture sizes it, whether the preview bleeds under punched ports, whether a
 * sequence draws stack backs, which selection links it can join, and whether
 * Review reads it.
 *
 * Kinds that share every field share a record. `image`, `pdf` and `tiff` do.
 * `tiff-text` is picture-sized and full-bleed, and a sequence of it draws no
 * stack backs. Eval summaries and comparisons open at the table's size; Review
 * and selection links leave them out. `file` is the fallback.
 *
 * Lookup tries an exact `id@version`, then the preview kind, then `file`.
 */
import type { ArtifactPreviewKind, ArtifactRef } from "@/lib/api";

import type { ArtifactViewerEffect } from "../artifact-interactions";
import {
  DEFAULT_ARTIFACT_CARD_WIDTH,
  DEFAULT_ARTIFACT_MAP_BODY_HEIGHT,
  DEFAULT_ARTIFACT_MAP_CARD_WIDTH,
  DEFAULT_ARTIFACT_TABLE_BODY_HEIGHT,
  DEFAULT_ARTIFACT_TABLE_CARD_WIDTH,
} from "../artifact-card";
import { artifactTypeKey } from "../artifact-type-key";

/**
 * What a card's preview can do in a selection link.
 *
 * Defined here so `selection-links-reducer.ts` can read this module without a
 * cycle: that reducer re-exports the type.
 */
export interface SelectionLinkCapability {
  /** It publishes its fields and a selection of rows or features. */
  readonly source: boolean;
  /** What it does with rows selected in another card. Empty: never a target. */
  readonly effects: readonly ArtifactViewerEffect[];
}

export const NO_SELECTION_LINKS: SelectionLinkCapability = {
  source: false,
  effects: [],
};

/** A table publishes rows and can filter or highlight another card. It cannot focus. */
const TABLE_SELECTION_LINKS: SelectionLinkCapability = {
  source: true,
  effects: ["filter", "highlight"],
};

/** A map publishes features and can focus, filter or highlight another card. */
const MAP_SELECTION_LINKS: SelectionLinkCapability = {
  source: true,
  effects: ["focus", "filter", "highlight"],
};

export interface ArtifactCardLayoutPolicy {
  readonly defaultWidth: number;
  readonly defaultHeight: number;
  /** Uses the image's natural aspect (`cellArtifactImageCells`) when one is known. */
  readonly isPictureSized: boolean;
  /** The preview extends beneath punched port cutouts on canvas cards. */
  readonly isFullBleed: boolean;
  /** A sequence draws fanned stack backs. */
  readonly isStackable: boolean;
}

export interface ArtifactPresentationMetadata {
  readonly id: string;
  readonly typeKeys?: readonly string[];
  readonly previewKinds?: readonly ArtifactPreviewKind[];
  readonly cardLayout: ArtifactCardLayoutPolicy;
  readonly selectionLinks: SelectionLinkCapability;
  readonly reviewable: boolean;
  readonly hasNativePaneEditor?: boolean;
}

/**
 * Body height `defaultCardPixels` used for every kind other than a table, an
 * eval summary or comparison, or a map: six 25px cells. Picture kinds still
 * carry it; the adapter ignores it when `isPictureSized` sizes the card from
 * the image.
 */
const GENERIC_CARD_BODY_HEIGHT = 150;

function cardLayout(
  defaultWidth: number,
  defaultHeight: number,
  options?: {
    readonly isPictureSized?: boolean;
    readonly isFullBleed?: boolean;
    readonly isStackable?: boolean;
  },
): ArtifactCardLayoutPolicy {
  return {
    defaultWidth,
    defaultHeight,
    isPictureSized: options?.isPictureSized ?? false,
    isFullBleed: options?.isFullBleed ?? false,
    isStackable: options?.isStackable ?? false,
  };
}

const GENERIC_LAYOUT = cardLayout(
  DEFAULT_ARTIFACT_CARD_WIDTH,
  GENERIC_CARD_BODY_HEIGHT,
);

/** Picture cards that also stack: `image`, `pdf` and `tiff`. */
const STACKED_PICTURE_LAYOUT = cardLayout(
  DEFAULT_ARTIFACT_CARD_WIDTH,
  GENERIC_CARD_BODY_HEIGHT,
  { isPictureSized: true, isFullBleed: true, isStackable: true },
);

const TABLE_LAYOUT = cardLayout(
  DEFAULT_ARTIFACT_TABLE_CARD_WIDTH,
  DEFAULT_ARTIFACT_TABLE_BODY_HEIGHT,
);

const MAP_LAYOUT = cardLayout(
  DEFAULT_ARTIFACT_MAP_CARD_WIDTH,
  DEFAULT_ARTIFACT_MAP_BODY_HEIGHT,
  { isFullBleed: true },
);

const IMAGE_METADATA: ArtifactPresentationMetadata = {
  id: "image",
  previewKinds: ["image", "pdf"],
  cardLayout: STACKED_PICTURE_LAYOUT,
  selectionLinks: NO_SELECTION_LINKS,
  reviewable: true,
};

const TIFF_METADATA: ArtifactPresentationMetadata = {
  id: "tiff",
  // The original scan and the preprocessed virtual raster both draw as a
  // TIFF pane, with or without the catalog's preview kind.
  typeKeys: ["file.tiff@1", "image.virtual_raster@1"],
  previewKinds: ["tiff"],
  cardLayout: STACKED_PICTURE_LAYOUT,
  selectionLinks: NO_SELECTION_LINKS,
  reviewable: true,
};

const TIFF_WINDOW_METADATA: ArtifactPresentationMetadata = {
  id: "tiff-window",
  typeKeys: ["image.tiff_window@1"],
  previewKinds: ["tiff-window"],
  cardLayout: STACKED_PICTURE_LAYOUT,
  selectionLinks: NO_SELECTION_LINKS,
  reviewable: false,
};

const TIFF_TEXT_METADATA: ArtifactPresentationMetadata = {
  id: "tiff-text",
  typeKeys: ["ocr.tiff_text_regions@1", "ocr.tiff_recognized_text@1"],
  previewKinds: ["tiff-text"],
  cardLayout: cardLayout(
    DEFAULT_ARTIFACT_CARD_WIDTH,
    GENERIC_CARD_BODY_HEIGHT,
    { isPictureSized: true, isFullBleed: true },
  ),
  selectionLinks: NO_SELECTION_LINKS,
  reviewable: true,
};

const TABLE_METADATA: ArtifactPresentationMetadata = {
  id: "table",
  typeKeys: ["table.data@1"],
  previewKinds: ["table"],
  cardLayout: TABLE_LAYOUT,
  selectionLinks: TABLE_SELECTION_LINKS,
  reviewable: true,
};

const MAP_METADATA: ArtifactPresentationMetadata = {
  id: "map",
  previewKinds: ["map"],
  cardLayout: MAP_LAYOUT,
  selectionLinks: MAP_SELECTION_LINKS,
  reviewable: false,
};

/**
 * `scalar.*@1` from the presentation plan is these four scalar types, plus the
 * JSON and Markdown types that share this policy. A later scalar type still
 * resolves by its preview kind until it is listed.
 */
const TEXT_METADATA: ArtifactPresentationMetadata = {
  id: "text",
  typeKeys: [
    "json.data@1",
    "scalar.boolean@1",
    "scalar.integer@1",
    "scalar.number@1",
    "scalar.text@1",
    "text.markdown@1",
  ],
  previewKinds: ["text", "markdown"],
  cardLayout: GENERIC_LAYOUT,
  selectionLinks: NO_SELECTION_LINKS,
  reviewable: true,
};

/** An Answer format reads as a list of fields, not as the JSON it is stored in. */
const SCHEMA_METADATA: ArtifactPresentationMetadata = {
  ...TEXT_METADATA,
  id: "schema",
  typeKeys: ["json.schema@1"],
  previewKinds: undefined,
};

const HTML_PAGE_METADATA: ArtifactPresentationMetadata = {
  id: "html-page",
  previewKinds: ["html-page"],
  cardLayout: GENERIC_LAYOUT,
  selectionLinks: NO_SELECTION_LINKS,
  reviewable: false,
};

/** Same opening size as a table. Review and selection links leave these out. */
const EVAL_SUMMARY_METADATA: ArtifactPresentationMetadata = {
  id: "eval-summary",
  previewKinds: ["eval-summary", "eval-comparison"],
  cardLayout: TABLE_LAYOUT,
  selectionLinks: NO_SELECTION_LINKS,
  reviewable: false,
};

const EVAL_RESULT_METADATA: ArtifactPresentationMetadata = {
  id: "eval-result",
  previewKinds: ["eval-result"],
  cardLayout: GENERIC_LAYOUT,
  selectionLinks: NO_SELECTION_LINKS,
  reviewable: false,
};

export const FILE_FALLBACK_METADATA: ArtifactPresentationMetadata = {
  id: "file",
  previewKinds: ["file"],
  cardLayout: GENERIC_LAYOUT,
  selectionLinks: NO_SELECTION_LINKS,
  reviewable: false,
};

export const ARTIFACT_PRESENTATION_METADATA: readonly ArtifactPresentationMetadata[] =
  [
    IMAGE_METADATA,
    TIFF_METADATA,
    TIFF_WINDOW_METADATA,
    TIFF_TEXT_METADATA,
    TABLE_METADATA,
    MAP_METADATA,
    TEXT_METADATA,
    SCHEMA_METADATA,
    HTML_PAGE_METADATA,
    EVAL_SUMMARY_METADATA,
    EVAL_RESULT_METADATA,
    FILE_FALLBACK_METADATA,
  ];

interface PresentationMetadataIndex {
  readonly byTypeKey: ReadonlyMap<string, ArtifactPresentationMetadata>;
  readonly byPreviewKind: ReadonlyMap<
    ArtifactPreviewKind,
    ArtifactPresentationMetadata
  >;
}

function indexPresentationMetadata(
  entries: readonly ArtifactPresentationMetadata[],
): PresentationMetadataIndex {
  const byTypeKey = new Map<string, ArtifactPresentationMetadata>();
  const byPreviewKind = new Map<
    ArtifactPreviewKind,
    ArtifactPresentationMetadata
  >();
  for (const entry of entries) {
    for (const typeKey of entry.typeKeys ?? []) {
      const existing = byTypeKey.get(typeKey);
      if (existing) {
        throw new Error(
          `Duplicate presentation registration for typeKey "${typeKey}" (${existing.id} and ${entry.id})`,
        );
      }
      byTypeKey.set(typeKey, entry);
    }
    for (const kind of entry.previewKinds ?? []) {
      const existing = byPreviewKind.get(kind);
      if (existing) {
        throw new Error(
          `Duplicate presentation registration for previewKind "${kind}" (${existing.id} and ${entry.id})`,
        );
      }
      byPreviewKind.set(kind, entry);
    }
  }
  return { byTypeKey, byPreviewKind };
}

const PRESENTATION_METADATA_INDEX = indexPresentationMetadata(
  ARTIFACT_PRESENTATION_METADATA,
);

function reviewablePreviewKinds(
  entries: readonly ArtifactPresentationMetadata[],
): ReadonlySet<ArtifactPreviewKind> {
  const kinds = new Set<ArtifactPreviewKind>();
  for (const entry of entries) {
    if (!entry.reviewable || !entry.previewKinds) continue;
    for (const kind of entry.previewKinds) kinds.add(kind);
  }
  return kinds;
}

/**
 * Preview kinds Review reads (§8.1): text, tables, scans and pictures.
 * Maps, files, web pages and evaluation results stay on the card.
 */
export const REVIEWABLE_PREVIEW_KINDS: ReadonlySet<ArtifactPreviewKind> =
  reviewablePreviewKinds(ARTIFACT_PRESENTATION_METADATA);

export function resolvePresentationMetadata(input: {
  readonly artifact?: Pick<
    ArtifactRef,
    "artifact_type" | "schema_version"
  > | null;
  readonly previewKind?: ArtifactPreviewKind | null;
}): ArtifactPresentationMetadata {
  if (input.artifact) {
    const key = artifactTypeKey({
      id: input.artifact.artifact_type,
      schema_version: input.artifact.schema_version,
    });
    const exact = PRESENTATION_METADATA_INDEX.byTypeKey.get(key);
    if (exact) return exact;
  }
  if (input.previewKind) {
    const byKind = PRESENTATION_METADATA_INDEX.byPreviewKind.get(
      input.previewKind,
    );
    if (byKind) return byKind;
  }
  return FILE_FALLBACK_METADATA;
}

export function resolvePresentationMetadataByKind(
  previewKind: ArtifactPreviewKind,
): ArtifactPresentationMetadata {
  return resolvePresentationMetadata({ previewKind });
}
