import { describe, expect, it } from "vitest";

import {
  readTiffTextCardPayload,
  SOURCE_REGION_MAX_PIXELS,
  tiffTextCardImageUrl,
} from "./tiff-text-card-preview";

const SOURCE = {
  artifact_id: "scan-1",
  artifact_type: "file.tiff",
  schema_version: 1,
};

const RASTER = {
  artifact_id: "raster-1",
  artifact_type: "image.virtual_raster",
  schema_version: 1,
};

const WINDOW = { page: 3, col: 1200, row: 800, width: 780, height: 682 };

describe("readTiffTextCardPayload", () => {
  it("reads the raster id ahead of the source id, plus the window", () => {
    expect(
      readTiffTextCardPayload({
        source: SOURCE,
        raster: RASTER,
        window: WINDOW,
        regions: [],
      }),
    ).toEqual({ rasterId: "raster-1", sourceId: "scan-1", window: WINDOW });
  });

  it("reads a payload with no raster (stored before the field existed)", () => {
    expect(
      readTiffTextCardPayload({ source: SOURCE, window: WINDOW, regions: [] }),
    ).toEqual({ rasterId: undefined, sourceId: "scan-1", window: WINDOW });
  });

  it("returns null for a payload that is not an object, and drops an invalid window", () => {
    expect(readTiffTextCardPayload(null)).toBeNull();
    expect(readTiffTextCardPayload("text")).toBeNull();
    expect(
      readTiffTextCardPayload({
        source: SOURCE,
        window: { page: 0, col: 0, row: 0, width: 0, height: -3 },
        regions: [],
      }),
    ).toEqual({ rasterId: undefined, sourceId: "scan-1", window: null });
  });
});

describe("tiffTextCardImageUrl", () => {
  it("serves a small window as one cropped PNG of the scan", () => {
    expect(
      tiffTextCardImageUrl({
        workspaceId: "ws",
        scanId: "raster-1",
        window: WINDOW,
      }),
    ).toBe(
      "/api/v1/workspaces/ws/artifacts/raster-1/source/region" +
        "?x=1200&y=800&width=780&height=682&page=3&max_edge=512",
    );
  });

  it("falls back to the whole-sheet thumbnail when the window is larger than the region limit", () => {
    const huge = { page: 0, col: 0, row: 0, width: 158_000, height: 168_000 };
    expect(huge.width * huge.height).toBeGreaterThan(SOURCE_REGION_MAX_PIXELS);
    expect(
      tiffTextCardImageUrl({
        workspaceId: "ws",
        scanId: "scan-1",
        window: huge,
      }),
    ).toBe(
      "/api/v1/workspaces/ws/artifacts/scan-1/image/thumbnail?edge=512&page=0",
    );
  });

  it("falls back to the thumbnail at exactly the limit's boundary and when the window is missing", () => {
    const atLimit = { page: 1, col: 0, row: 0, width: 1000, height: 1000 };
    expect(atLimit.width * atLimit.height).toBe(SOURCE_REGION_MAX_PIXELS);
    expect(
      tiffTextCardImageUrl({
        workspaceId: "ws",
        scanId: "scan-1",
        window: atLimit,
      }),
    ).toContain("/source/region?");
    expect(
      tiffTextCardImageUrl({
        workspaceId: "ws",
        scanId: "scan-1",
        window: null,
      }),
    ).toBe(
      "/api/v1/workspaces/ws/artifacts/scan-1/image/thumbnail?edge=512&page=0",
    );
    expect(tiffTextCardImageUrl({ workspaceId: "ws", scanId: "scan-1" })).toBe(
      "/api/v1/workspaces/ws/artifacts/scan-1/image/thumbnail?edge=512&page=0",
    );
  });

  it("keeps the window's page on the thumbnail fallback", () => {
    expect(
      tiffTextCardImageUrl({
        workspaceId: "ws",
        scanId: "scan-1",
        window: { page: 4, col: 0, row: 0, width: 2000, height: 2000 },
      }),
    ).toBe(
      "/api/v1/workspaces/ws/artifacts/scan-1/image/thumbnail?edge=512&page=4",
    );
  });
});
