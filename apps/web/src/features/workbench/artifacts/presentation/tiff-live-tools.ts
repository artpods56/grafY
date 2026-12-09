/**
 * What a live call's output means to a TIFF pane.
 *
 * A detection and a recognition are both region payloads, so the two are read
 * here rather than in each viewer: the polygons a pane draws as a preview, or
 * the words that belong to the regions the call was pointed at. Anything else
 * the node produced stays an artifact to open.
 */
"use client";

import * as React from "react";

import type { ArtifactRef } from "@/lib/api";

import type { EditableTextRegion } from "../editors/tiff-text-regions/types";
import type { LiveToolResult } from "./selection-tools";
import {
  parseDetectedRegionsPayload,
  parseRecognizedReadingsPayload,
} from "./useLiveNodeTool";
import { useLiveToolPayload } from "./pane-live-tools";

const TIFF_TEXT_REGIONS_TYPE = "ocr.tiff_text_regions";
const TIFF_RECOGNIZED_TEXT_TYPE = "ocr.tiff_recognized_text";

export type TiffLiveToolOutput =
  /** Polygons to preview on the scan, and to merge into the page. */
  | {
      readonly kind: "regions";
      readonly regions: readonly EditableTextRegion[];
    }
  /** Words for regions the pane already holds, by their index in the page. */
  | {
      readonly kind: "readings";
      readonly readings: readonly {
        readonly index: number;
        readonly text: string;
      }[];
    }
  /** An output this pane draws somewhere else. */
  | { readonly kind: "artifact"; readonly ref: ArtifactRef };

function typeOf(ref: ArtifactRef | null): string | null {
  return ref?.artifact_type ?? null;
}

function isRegionArtifact(ref: ArtifactRef | null): boolean {
  const type = typeOf(ref);
  return type === TIFF_TEXT_REGIONS_TYPE || type === TIFF_RECOGNIZED_TEXT_TYPE;
}

/**
 * The pane's reading of a finished call.
 *
 * `recognizeIndices` is where the selected regions sit in the whole page's
 * region list, and is non-null only when the call ran on a region subset — the
 * recognizer answers with its input's regions in that same order, so the
 * readings can be put back where they belong.
 */
export function useTiffLiveToolOutput(
  workspaceId: string,
  result: LiveToolResult | null,
  recognizeIndices: readonly number[] | null,
): TiffLiveToolOutput | null {
  const primaryRef = result?.primaryRef ?? null;
  const regionArtifact = isRegionArtifact(primaryRef);
  const read = useLiveToolPayload(
    workspaceId,
    result && regionArtifact ? result : null,
  );
  return React.useMemo(() => {
    if (!primaryRef) return null;
    // A detection the pane cannot read is still an artifact the pane can open.
    if (!regionArtifact || read?.payload == null) {
      return { kind: "artifact", ref: primaryRef };
    }
    if (
      recognizeIndices !== null &&
      typeOf(primaryRef) === TIFF_RECOGNIZED_TEXT_TYPE
    ) {
      return {
        kind: "readings",
        readings: parseRecognizedReadingsPayload(
          read.payload,
          recognizeIndices,
        ),
      };
    }
    return {
      kind: "regions",
      regions: parseDetectedRegionsPayload(read.payload),
    };
  }, [primaryRef, read, recognizeIndices, regionArtifact]);
}
