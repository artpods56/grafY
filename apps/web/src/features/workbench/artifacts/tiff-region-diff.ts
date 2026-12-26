import type { TiffRegionDiff } from "@/lib/api/contract";

import type { PixelPolygon } from "./tiff-reading-label";

export interface ModifiedTiffRegion {
  readonly baseIndex: number;
  readonly geometryChanged: boolean;
  readonly axisOnly?: boolean;
  readonly textChanged: boolean;
  readonly previousText: string | null;
  readonly currentText: string | null;
  readonly basePolygon: PixelPolygon;
}

/** A region of the origin that the drawn result no longer has. */
export interface DeletedTiffRegion {
  readonly baseIndex: number;
  readonly polygon: PixelPolygon;
  readonly text: string | null;
  readonly reason: string | null;
  readonly mergedInto: number | null;
}

/** A region diff keyed the way the overlay draws it: by target region index. */
export interface TiffRegionChanges {
  readonly added: ReadonlySet<number>;
  readonly modified: ReadonlyMap<number, ModifiedTiffRegion>;
  readonly deleted: readonly DeletedTiffRegion[];
  readonly summary: TiffRegionDiff["summary"];
  readonly method: TiffRegionDiff["method"];
}

function displayedText(
  text: string | null,
  readingText: string | null,
): string | null {
  return readingText ?? text;
}

export function tiffRegionChanges(diff: TiffRegionDiff): TiffRegionChanges {
  return {
    added: new Set(diff.added.map((region) => region.index)),
    modified: new Map(
      diff.modified.map((region) => [
        region.target_index,
        {
          baseIndex: region.base_index,
          geometryChanged: region.geometry_changed,
          ...(region.geometry_changed &&
          (region.base_centerline || region.target_centerline) &&
          region.base_polygon.length === region.target_polygon.length &&
          region.base_polygon.every(
            ([x, y], i) =>
              x === region.target_polygon[i]?.[0] &&
              y === region.target_polygon[i]?.[1],
          )
            ? { axisOnly: true }
            : {}),
          textChanged: region.text_changed,
          previousText: displayedText(
            region.base_text,
            region.base_reading_text,
          ),
          currentText: displayedText(
            region.target_text,
            region.target_reading_text,
          ),
          basePolygon: region.base_polygon,
        },
      ]),
    ),
    deleted: diff.deleted.map((region) => ({
      baseIndex: region.index,
      polygon: region.polygon,
      text: displayedText(region.text, region.reading_text),
      reason: region.reason,
      mergedInto: region.merged_into,
    })),
    summary: diff.summary,
    method: diff.method,
  };
}

function quoted(text: string | null): string {
  return text?.trim() ? text : "(no text)";
}

export function modifiedRegionText(change: ModifiedTiffRegion): string {
  const lines: string[] = [];
  if (change.textChanged) {
    lines.push(
      `Was: ${quoted(change.previousText)}`,
      `Now: ${quoted(change.currentText)}`,
    );
  }
  if (change.geometryChanged)
    lines.push(change.axisOnly ? "Reading axis changed" : "Shape changed");
  return lines.join("\n");
}

export function deletedRegionText(region: DeletedTiffRegion): string {
  if (region.mergedInto !== null) return `Merged into #${region.mergedInto}`;
  const removed = `Removed: ${quoted(region.text)}`;
  return region.reason ? `${removed} (${region.reason})` : removed;
}
