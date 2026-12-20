import { previewTiles, visiblePixels } from "./TiffWindowPreview";
import { describe, expect, it } from "vitest";

import {
  coverTransform,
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

describe("coverTransform", () => {
  it("fills the box like object-fit: cover, centring the overflow", () => {
    // A 780×682 crop at (1200, 800) on a 250×175 plate: the width binds.
    const rect = { x: 1200, y: 800, width: 780, height: 682 };
    const box = { width: 250, height: 175 };
    const { scale, x, y } = coverTransform(rect, box);
    expect(scale).toBeCloseTo(250 / 780);
    // The crop's left edge lands on the box's left edge.
    expect(rect.x * scale + x).toBeCloseTo(0);
    // Its vertical overflow is split evenly above and below.
    const top = rect.y * scale + y;
    const bottom = (rect.y + rect.height) * scale + y;
    expect(top).toBeCloseTo(box.height - bottom);
    expect(top).toBeLessThan(0);
  });

  it("lets the height bind for a wide picture in a tall box", () => {
    const rect = { x: 0, y: 0, width: 400, height: 100 };
    const { scale, x, y } = coverTransform(rect, { width: 100, height: 100 });
    expect(scale).toBe(1);
    expect(y).toBe(0);
    expect(x).toBe(-150);
  });
});

describe("tiled window previews", () => {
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
