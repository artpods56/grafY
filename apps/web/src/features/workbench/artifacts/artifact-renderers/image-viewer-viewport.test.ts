import { describe, expect, it } from "vitest";

import {
  DOUBLE_CLICK_IMAGE_ZOOM,
  INITIAL_IMAGE_VIEWPORT,
  MAX_IMAGE_ZOOM,
  MIN_IMAGE_ZOOM,
  fittedImageSize,
  imageViewportReducer,
  imageViewportStateForRegion,
  isImageViewportDefault,
  normalizeSessionImageRegion,
  normalizedRegionToPixels,
  stepImageZoom,
  wheelZoomFactor,
  type ImageViewportDimensions,
} from "./image-viewer-viewport";

const PORTRAIT_IN_LANDSCAPE: ImageViewportDimensions = {
  viewportWidth: 1000,
  viewportHeight: 600,
  naturalWidth: 700,
  naturalHeight: 1000,
};

describe("fittedImageSize", () => {
  it("fits a portrait image by height inside a landscape viewport", () => {
    const fitted = fittedImageSize(PORTRAIT_IN_LANDSCAPE);
    expect(fitted.width).toBeCloseTo(420);
    expect(fitted.height).toBeCloseTo(600);
  });

  it("fits a landscape image by width inside a portrait viewport", () => {
    const fitted = fittedImageSize({
      viewportWidth: 400,
      viewportHeight: 800,
      naturalWidth: 1600,
      naturalHeight: 800,
    });
    expect(fitted.width).toBeCloseTo(400);
    expect(fitted.height).toBeCloseTo(200);
  });

  it("falls back to the viewport size when natural dimensions are unknown", () => {
    expect(
      fittedImageSize({
        viewportWidth: 800,
        viewportHeight: 500,
        naturalWidth: 0,
        naturalHeight: 0,
      }),
    ).toEqual({ width: 800, height: 500 });
  });
});

describe("stepImageZoom", () => {
  it("steps down below 1x down to the minimum zoom", () => {
    expect(stepImageZoom(1, -1)).toBe(0.75);
    expect(stepImageZoom(0.75, -1)).toBe(0.5);
    expect(stepImageZoom(0.5, -1)).toBe(MIN_IMAGE_ZOOM);
    expect(stepImageZoom(MIN_IMAGE_ZOOM, -1)).toBe(MIN_IMAGE_ZOOM);
  });

  it("steps up above 1x up to the maximum zoom", () => {
    expect(stepImageZoom(1, 1)).toBe(1.25);
    expect(stepImageZoom(4, 1)).toBe(6);
    expect(stepImageZoom(MAX_IMAGE_ZOOM, 1)).toBe(MAX_IMAGE_ZOOM);
  });
});

describe("wheelZoomFactor", () => {
  it("zooms in for negative deltaY and out for positive deltaY", () => {
    expect(wheelZoomFactor(-100, 0, false)).toBeGreaterThan(1);
    expect(wheelZoomFactor(100, 0, false)).toBeLessThan(1);
    expect(wheelZoomFactor(0, 0, false)).toBe(1);
  });

  it("scales line-mode wheel events and ctrl-pinch events smoothly", () => {
    expect(wheelZoomFactor(-3, 1, false)).toBeGreaterThan(1);
    expect(wheelZoomFactor(-10, 0, true)).toBeGreaterThan(
      wheelZoomFactor(-10, 0, false),
    );
  });
});

describe("imageViewportReducer", () => {
  it("zooms out below 1x and zooms in around a focal point", () => {
    const zoomedOut = imageViewportReducer(INITIAL_IMAGE_VIEWPORT, {
      type: "step_zoom",
      direction: -1,
      dims: PORTRAIT_IN_LANDSCAPE,
    });
    expect(zoomedOut.zoom).toBe(0.75);
    expect(zoomedOut.panX).toBe(0);
    expect(zoomedOut.panY).toBe(0);

    const zoomedAtCursor = imageViewportReducer(INITIAL_IMAGE_VIEWPORT, {
      type: "zoom_at",
      zoom: 2,
      focalX: 120,
      focalY: -80,
      dims: PORTRAIT_IN_LANDSCAPE,
    });
    expect(zoomedAtCursor.zoom).toBe(2);
    expect(zoomedAtCursor.panX).toBeCloseTo(-120);
    expect(zoomedAtCursor.panY).toBeCloseTo(80);
  });

  it("pans in both axes and clamps so the image stays partially reachable", () => {
    const panned = imageViewportReducer(INITIAL_IMAGE_VIEWPORT, {
      type: "pan_by",
      dx: 140,
      dy: -90,
      dims: PORTRAIT_IN_LANDSCAPE,
    });
    expect(panned.panX).toBe(140);
    expect(panned.panY).toBe(-90);

    const clamped = imageViewportReducer(INITIAL_IMAGE_VIEWPORT, {
      type: "pan_by",
      dx: 10_000,
      dy: -10_000,
      dims: PORTRAIT_IN_LANDSCAPE,
    });
    // maxPanX = (1000 + 420) / 2 - 48 = 662, maxPanY = (600 + 600) / 2 - 48 = 552
    expect(clamped.panX).toBeCloseTo(662);
    expect(clamped.panY).toBeCloseTo(-552);
  });

  it("toggles between fit and 2x on double-click and resets on reset", () => {
    const zoomed = imageViewportReducer(INITIAL_IMAGE_VIEWPORT, {
      type: "toggle_double_click",
      focalX: 50,
      focalY: -40,
      dims: PORTRAIT_IN_LANDSCAPE,
    });
    expect(zoomed.zoom).toBe(DOUBLE_CLICK_IMAGE_ZOOM);
    expect(isImageViewportDefault(zoomed)).toBe(false);

    const toggledBack = imageViewportReducer(zoomed, {
      type: "toggle_double_click",
      focalX: 50,
      focalY: -40,
      dims: PORTRAIT_IN_LANDSCAPE,
    });
    expect(toggledBack).toEqual(INITIAL_IMAGE_VIEWPORT);

    const panned = imageViewportReducer(INITIAL_IMAGE_VIEWPORT, {
      type: "pan_by",
      dx: 40,
      dy: 0,
      dims: PORTRAIT_IN_LANDSCAPE,
    });
    expect(
      imageViewportReducer(panned, {
        type: "toggle_double_click",
        focalX: 0,
        focalY: 0,
        dims: PORTRAIT_IN_LANDSCAPE,
      }),
    ).toEqual(INITIAL_IMAGE_VIEWPORT);

    expect(imageViewportReducer(zoomed, { type: "reset" })).toEqual(
      INITIAL_IMAGE_VIEWPORT,
    );
  });

  it("handles two-finger pinch zoom and pan together", () => {
    const pinched = imageViewportReducer(INITIAL_IMAGE_VIEWPORT, {
      type: "pinch",
      scaleFactor: 1.5,
      focalX: 40,
      focalY: 20,
      dx: 10,
      dy: -5,
      dims: PORTRAIT_IN_LANDSCAPE,
    });
    expect(pinched.zoom).toBeCloseTo(1.5);
    // Pan applies first (10, -5), then zoom 1.5x around (40, 20):
    // panX = 40 - (40 - 10) * 1.5 = -5, panY = 20 - (20 - (-5)) * 1.5 = -17.5
    expect(pinched.panX).toBeCloseTo(-5);
    expect(pinched.panY).toBeCloseTo(-17.5);
  });

  it("applies a View Session camera state verbatim", () => {
    const applied = imageViewportReducer(
      { zoom: 3, panX: 40, panY: -20 },
      { type: "session_apply", state: { zoom: 1.5, panX: -8, panY: 6 } },
    );
    expect(applied).toEqual({ zoom: 1.5, panX: -8, panY: 6 });
  });

  it("clamps two-finger pinch pan even at maximum zoom or unit scale factor", () => {
    const atMax = imageViewportReducer(
      { zoom: MAX_IMAGE_ZOOM, panX: 0, panY: 0 },
      {
        type: "pinch",
        scaleFactor: 1.5,
        focalX: 0,
        focalY: 0,
        dx: 50_000,
        dy: -50_000,
        dims: PORTRAIT_IN_LANDSCAPE,
      },
    );
    expect(atMax.zoom).toBe(MAX_IMAGE_ZOOM);
    // scaledW = 420 * 8 = 3360 -> maxPanX = (1000 + 3360) / 2 - 48 = 2132
    // scaledH = 600 * 8 = 4800 -> maxPanY = (600 + 4800) / 2 - 48 = 2652
    expect(atMax.panX).toBeCloseTo(2132);
    expect(atMax.panY).toBeCloseTo(-2652);

    const unitScale = imageViewportReducer(INITIAL_IMAGE_VIEWPORT, {
      type: "pinch",
      scaleFactor: 1,
      focalX: 0,
      focalY: 0,
      dx: -50_000,
      dy: 50_000,
      dims: PORTRAIT_IN_LANDSCAPE,
    });
    expect(unitScale.zoom).toBe(1);
    expect(unitScale.panX).toBeCloseTo(-662);
    expect(unitScale.panY).toBeCloseTo(552);
  });
});

describe("normalizeSessionImageRegion", () => {
  it("passes a region inside the image through unchanged", () => {
    expect(
      normalizeSessionImageRegion({
        x: 0.25,
        y: 0.25,
        width: 0.5,
        height: 0.5,
      }),
    ).toEqual({ x: 0.25, y: 0.25, width: 0.5, height: 0.5 });
  });

  it("clips a rectangle that reaches past the image's edges", () => {
    const clipped = normalizeSessionImageRegion({
      x: 0.8,
      y: -0.2,
      width: 0.5,
      height: 2,
    });
    expect(clipped?.x).toBeCloseTo(0.8);
    expect(clipped?.y).toBe(0);
    expect(clipped?.width).toBeCloseTo(0.2);
    expect(clipped?.height).toBe(1);
  });

  it("rejects empty, inverted, and non-finite rectangles", () => {
    expect(
      normalizeSessionImageRegion({ x: 0.5, y: 0.5, width: 0, height: 0.5 }),
    ).toBeNull();
    expect(
      normalizeSessionImageRegion({ x: 1, y: 0, width: 0.5, height: 0.5 }),
    ).toBeNull();
    expect(
      normalizeSessionImageRegion({
        x: Number.NaN,
        y: 0,
        width: 0.5,
        height: 0.5,
      }),
    ).toBeNull();
    expect(
      normalizeSessionImageRegion({
        x: 0,
        y: 0,
        width: Number.POSITIVE_INFINITY,
        height: 0.5,
      }),
    ).toBeNull();
  });
});

describe("normalizedRegionToPixels", () => {
  it("scales image fractions into the page's pixel rectangle", () => {
    const region = normalizeSessionImageRegion({
      x: 0.25,
      y: 0.25,
      width: 0.5,
      height: 0.5,
    });
    if (!region) throw new Error("valid region");
    expect(normalizedRegionToPixels(region, 800, 600)).toEqual({
      col: 200,
      row: 150,
      width: 400,
      height: 300,
    });
  });
});

describe("imageViewportStateForRegion", () => {
  it("fills the viewport with the region's half at the fitting zoom", () => {
    // Fitted 420x600 inside 1000x600: the top-left quadrant fits at
    // zoom = min(1000/210, 600/300) = 2, its centre 105/150 px from the
    // image centre before scaling, so the pan is (210, 300).
    const state = imageViewportStateForRegion(
      { x: 0, y: 0, width: 0.5, height: 0.5 },
      PORTRAIT_IN_LANDSCAPE,
    );
    expect(state).not.toBeNull();
    expect(state?.zoom).toBeCloseTo(2);
    expect(state?.panX).toBeCloseTo(210);
    expect(state?.panY).toBeCloseTo(300);
  });

  it("returns the default camera for the whole image", () => {
    expect(
      imageViewportStateForRegion(
        { x: 0, y: 0, width: 1, height: 1 },
        PORTRAIT_IN_LANDSCAPE,
      ),
    ).toEqual(INITIAL_IMAGE_VIEWPORT);
  });

  it("centres a centred region and keeps it centred", () => {
    const state = imageViewportStateForRegion(
      { x: 0.25, y: 0.25, width: 0.5, height: 0.5 },
      PORTRAIT_IN_LANDSCAPE,
    );
    expect(state?.zoom).toBeCloseTo(2);
    expect(state?.panX).toBeCloseTo(0);
    expect(state?.panY).toBeCloseTo(0);
  });

  it("caps a sliver of a region at the maximum zoom", () => {
    const state = imageViewportStateForRegion(
      { x: 0.5, y: 0.5, width: 0.0001, height: 0.0001 },
      PORTRAIT_IN_LANDSCAPE,
    );
    expect(state?.zoom).toBe(MAX_IMAGE_ZOOM);
  });

  it("declines a frame that is not laid out yet", () => {
    expect(
      imageViewportStateForRegion(
        { x: 0, y: 0, width: 0.5, height: 0.5 },
        {
          viewportWidth: 0,
          viewportHeight: 0,
          naturalWidth: 800,
          naturalHeight: 600,
        },
      ),
    ).toBeNull();
  });

  it("clamps the pan so the image stays partially reachable", () => {
    // Bottom-right quadrant at zoom 2 wants pan (-210, -300); the clamp
    // keeps it (max 662/552), while an out-of-range centre cannot escape.
    const state = imageViewportStateForRegion(
      { x: 0.5, y: 0.5, width: 0.5, height: 0.5 },
      PORTRAIT_IN_LANDSCAPE,
    );
    expect(state?.panX).toBeCloseTo(-210);
    expect(state?.panY).toBeCloseTo(-300);
  });
});
