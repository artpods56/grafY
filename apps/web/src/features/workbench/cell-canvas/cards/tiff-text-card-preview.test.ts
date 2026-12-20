import { visiblePixels } from "../../artifacts/tiff-content-bounds";
import { pageCrop, previewTiles } from "./TiffWindowPreview";
import { describe, expect, it } from "vitest";

import {
  containTransform,
  SOURCE_REGION_MAX_PIXELS,
  tiffTextCardImageUrl,
  tiffTextCardPictureRect,
} from "./tiff-text-card-preview";

const WINDOW = { page: 3, col: 1200, row: 800, width: 780, height: 682 };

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
        "?x=1200&y=800&width=780&height=682&page=3&max_edge=1024",
    );
  });

  it("requires tiles above the region limit", () => {
    const huge = { page: 0, col: 0, row: 0, width: 158_000, height: 168_000 };
    expect(huge.width * huge.height).toBeGreaterThan(SOURCE_REGION_MAX_PIXELS);
    expect(
      tiffTextCardImageUrl({
        workspaceId: "ws",
        scanId: "scan-1",
        window: huge,
      }),
    ).toBeNull();
  });

  it("uses a crop at the limit and a thumbnail without a window", () => {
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
});

describe("tiffTextCardPictureRect", () => {
  it("is the window itself when the card shows a crop of it", () => {
    expect(tiffTextCardPictureRect(WINDOW)).toEqual({
      x: 1200,
      y: 800,
      width: 780,
      height: 682,
    });
  });

  it("keeps large window outlines in page coordinates", () => {
    const large = { page: 0, col: 100, row: 0, width: 4000, height: 3000 };
    expect(tiffTextCardPictureRect(large)).toEqual({
      x: 100,
      y: 0,
      width: 4000,
      height: 3000,
    });
    expect(tiffTextCardPictureRect(null)).toBeNull();
  });
});

describe("containTransform", () => {
  it("keeps adjacent windows at the same scale without clipping their shared edge", () => {
    const box = { width: 250, height: 175 };
    const first = { x: 1200, y: 800, width: 780, height: 682 };
    const second = { ...first, x: first.x + first.width };
    const a = containTransform(first, box);
    const b = containTransform(second, box);
    expect(a.scale).toBeCloseTo(175 / 682);
    expect(b.scale).toBe(a.scale);
    expect(a.x + second.x * a.scale).toBeCloseTo(
      box.width - (b.x + second.x * b.scale),
    );
    expect(a.x + first.x * a.scale).toBeGreaterThan(0);
  });

  it("centres a wide window without losing the sides", () => {
    const rect = { x: 0, y: 0, width: 400, height: 100 };
    expect(containTransform(rect, { width: 100, height: 100 })).toEqual({
      scale: 0.25,
      x: 0,
      y: 37.5,
    });
  });
});

describe("tiled window previews", () => {
  it("uses the source resolution of a small mask instead of stretching its overview pixels", () => {
    const info = {
      width: 16384,
      height: 8192,
      tile_size: 256,
      max_level: 14,
      min_level: 8,
      tile_format: "png",
      page_count: 1,
      has_alpha: true,
      georeferenced: false,
    } as const;
    const rect = pageCrop(
      { x: 128, y: 64, width: 32, height: 16 },
      { naturalWidth: 512, naturalHeight: 256 },
      info,
    );
    expect(rect).toEqual({ x: 4096, y: 2048, width: 1024, height: 512 });
    const plan = previewTiles(info, rect, 1024);
    expect(plan.scale).toBe(1);
    expect(plan.tiles).toHaveLength(8);
    expect(plan.tiles[0]).toMatchObject({ x: 16, y: 8, z: 14 });
  });
  it("rounds partial edge pixels outward without crossing the page", () => {
    expect(
      pageCrop(
        { x: 1, y: 1, width: 2, height: 2 },
        { naturalWidth: 3, naturalHeight: 3 },
        { width: 100, height: 80 },
      ),
    ).toEqual({ x: 33, y: 26, width: 67, height: 54 });
  });
  it("selects just the intersecting tiles and offsets them to the window origin", () => {
    const plan = previewTiles(
      {
        width: 8192,
        height: 8192,
        tile_size: 256,
        max_level: 13,
        min_level: 8,
        tile_format: "png",
        page_count: 1,
        has_alpha: true,
        georeferenced: false,
      },
      { x: 1536, y: 2304, width: 2048, height: 1024 },
    );
    expect(plan.scale).toBe(4);
    expect(plan.tiles).toHaveLength(6);
    expect(plan.tiles[0]).toEqual({ x: 1, y: 2, z: 11, left: -128, top: -64 });
    expect(plan.tiles.at(-1)).toEqual({
      x: 3,
      y: 3,
      z: 11,
      left: 384,
      top: 192,
    });
  });

  it("trims transparent margins and preserves a fully transparent window", () => {
    const pixels = new Uint8ClampedArray(5 * 4 * 4);
    expect(visiblePixels(pixels, 5, 4)).toEqual({
      x: 0,
      y: 0,
      width: 5,
      height: 4,
    });
    pixels[4 * (5 + 2) + 3] = 255;
    pixels[4 * (10 + 3) + 3] = 120;
    expect(visiblePixels(pixels, 5, 4)).toEqual({
      x: 2,
      y: 1,
      width: 2,
      height: 2,
    });
  });
});
