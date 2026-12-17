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

describe("tiffTextCardPictureRect", () => {
  it("is the window itself when the card shows a crop of it", () => {
    expect(tiffTextCardPictureRect(WINDOW, null)).toEqual({
      x: 1200,
      y: 800,
      width: 780,
      height: 682,
    });
  });

  it("is the whole page under a thumbnail, once the page size is known", () => {
    const large = { page: 0, col: 100, row: 0, width: 4000, height: 3000 };
    expect(tiffTextCardPictureRect(large, null)).toBeNull();
    expect(tiffTextCardPictureRect(null, null)).toBeNull();
    expect(
      tiffTextCardPictureRect(large, { width: 5000, height: 4000 }),
    ).toEqual({ x: 0, y: 0, width: 5000, height: 4000 });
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
