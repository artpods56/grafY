import { describe, expect, it } from "vitest";

import {
  DOUBLE_CLICK_IMAGE_ZOOM,
  INITIAL_IMAGE_VIEWPORT,
  MAX_IMAGE_ZOOM,
  MIN_IMAGE_ZOOM,
  fittedImageSize,
  imageViewportReducer,
  isImageViewportDefault,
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
