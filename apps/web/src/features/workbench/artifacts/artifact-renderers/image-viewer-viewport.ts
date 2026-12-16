/**
 * Pure zoom and pan state machine for a focused image artifact viewport.
 *
 * `zoom` is relative to fit-in-viewport (1 = the entire image fits inside the
 * viewport with `object-fit: contain`). `panX` and `panY` are offsets from the
 * viewport center in viewport-local CSS pixels, applied before `scale(zoom)` in
 * `translate3d(panX, panY, 0) scale(zoom)` with `transform-origin: center`.
 */

export const MIN_IMAGE_ZOOM = 0.25;
export const MAX_IMAGE_ZOOM = 8;
export const DOUBLE_CLICK_IMAGE_ZOOM = 2;

export const IMAGE_ZOOM_STEPS = [
  0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8,
] as const;

const MIN_VISIBLE_MARGIN_PX = 48;
const ZOOM_EPSILON = 1e-6;

export interface ImageViewportDimensions {
  /** Viewport box size in local CSS pixels. */
  viewportWidth: number;
  viewportHeight: number;
  /** Decoded natural image size in pixels (0 when unknown). */
  naturalWidth: number;
  naturalHeight: number;
}

export interface ImageViewportState {
  zoom: number;
  panX: number;
  panY: number;
}

export const INITIAL_IMAGE_VIEWPORT: ImageViewportState = {
  zoom: 1,
  panX: 0,
  panY: 0,
};

export type ImageViewportAction =
  | {
      type: "zoom_at";
      zoom: number;
      /** Focal point offset from viewport center in local CSS pixels. */
      focalX?: number;
      focalY?: number;
      dims: ImageViewportDimensions;
    }
  | {
      type: "zoom_by";
      /** Multiplicative zoom factor (>1 zooms in, <1 zooms out). */
      factor: number;
      /** Focal point offset from viewport center in local CSS pixels. */
      focalX?: number;
      focalY?: number;
      dims: ImageViewportDimensions;
    }
  | {
      type: "step_zoom";
      direction: 1 | -1;
      dims: ImageViewportDimensions;
    }
  | {
      type: "pan_by";
      dx: number;
      dy: number;
      dims: ImageViewportDimensions;
    }
  | {
      type: "pinch";
      /** Ratio of new pinch distance to previous pinch distance. */
      scaleFactor: number;
      /** Current midpoint offset from viewport center in local CSS pixels. */
      focalX: number;
      focalY: number;
      /** Midpoint translation since the previous pointer sample. */
      dx: number;
      dy: number;
      dims: ImageViewportDimensions;
    }
  | {
      type: "toggle_double_click";
      focalX: number;
      focalY: number;
      dims: ImageViewportDimensions;
    }
  | { type: "reset" }
  | {
      type: "clamp";
      dims: ImageViewportDimensions;
    }
  | {
      /**
       * Replace the camera with a state a View Session asked for. The state is
       * already clamped by `imageViewportStateForRegion`, so the reducer takes
       * it verbatim and no later render re-applies it.
       */
      type: "session_apply";
      state: ImageViewportState;
    };

export function clampImageZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return INITIAL_IMAGE_VIEWPORT.zoom;
  return Math.min(MAX_IMAGE_ZOOM, Math.max(MIN_IMAGE_ZOOM, zoom));
}

export function stepImageZoom(current: number, direction: 1 | -1): number {
  if (direction > 0) {
    return (
      IMAGE_ZOOM_STEPS.find((step) => step > current + ZOOM_EPSILON) ??
      MAX_IMAGE_ZOOM
    );
  }
  let below: number = MIN_IMAGE_ZOOM;
  for (const step of IMAGE_ZOOM_STEPS) {
    if (step < current - ZOOM_EPSILON) below = step;
  }
  return below;
}

/**
 * Normalizes a DOM wheel event into a multiplicative zoom factor (>1 zooms in,
 * <1 zooms out). Trackpad pinch gestures emit `ctrlKey: true` with small pixel
 * deltas; regular mouse wheels emit larger pixel or line deltas.
 */
export function wheelZoomFactor(
  deltaY: number,
  deltaMode: number,
  ctrlKey: boolean,
): number {
  if (!Number.isFinite(deltaY) || deltaY === 0) return 1;
  let pixels = deltaY;
  if (deltaMode === 1) pixels *= 16;
  else if (deltaMode === 2) pixels *= 400;
  const clamped = Math.max(-240, Math.min(240, pixels));
  const sensitivity = ctrlKey ? 0.008 : 0.002;
  return Math.exp(-clamped * sensitivity);
}

/**
 * The rendered image size at `zoom === 1` under `object-fit: contain`.
 * Falls back to the full viewport size when natural dimensions are unknown.
 */
export function fittedImageSize(dims: ImageViewportDimensions): {
  width: number;
  height: number;
} {
  if (dims.viewportWidth <= 0 || dims.viewportHeight <= 0) {
    return { width: 0, height: 0 };
  }
  if (dims.naturalWidth <= 0 || dims.naturalHeight <= 0) {
    return { width: dims.viewportWidth, height: dims.viewportHeight };
  }
  const scale = Math.min(
    dims.viewportWidth / dims.naturalWidth,
    dims.viewportHeight / dims.naturalHeight,
  );
  return {
    width: dims.naturalWidth * scale,
    height: dims.naturalHeight * scale,
  };
}

function clampPan(
  panX: number,
  panY: number,
  zoom: number,
  dims: ImageViewportDimensions,
): { panX: number; panY: number } {
  if (dims.viewportWidth <= 0 || dims.viewportHeight <= 0) {
    return { panX, panY };
  }
  const fitted = fittedImageSize(dims);
  const scaledWidth = fitted.width * zoom;
  const scaledHeight = fitted.height * zoom;
  const marginX = Math.min(MIN_VISIBLE_MARGIN_PX, scaledWidth / 2);
  const marginY = Math.min(MIN_VISIBLE_MARGIN_PX, scaledHeight / 2);
  const maxPanX = Math.max(0, (dims.viewportWidth + scaledWidth) / 2 - marginX);
  const maxPanY = Math.max(
    0,
    (dims.viewportHeight + scaledHeight) / 2 - marginY,
  );
  return {
    panX: Math.min(maxPanX, Math.max(-maxPanX, panX)),
    panY: Math.min(maxPanY, Math.max(-maxPanY, panY)),
  };
}

function zoomAroundPoint(
  state: ImageViewportState,
  targetZoom: number,
  focalX: number,
  focalY: number,
  dims: ImageViewportDimensions,
): ImageViewportState {
  const nextZoom = clampImageZoom(targetZoom);
  if (Math.abs(nextZoom - state.zoom) < ZOOM_EPSILON) {
    return state;
  }
  const ratio = nextZoom / state.zoom;
  const rawPanX = focalX - (focalX - state.panX) * ratio;
  const rawPanY = focalY - (focalY - state.panY) * ratio;
  const clamped = clampPan(rawPanX, rawPanY, nextZoom, dims);
  return {
    zoom: nextZoom,
    panX: clamped.panX,
    panY: clamped.panY,
  };
}

/**
 * A rectangular region of an image, as fractions of its own size measured
 * from the upper-left corner, the way a View Session viewport addresses a
 * scan. Each fraction is in `[0..1]`.
 */
export interface NormalizedImageRegion {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Validates a session image viewport's region (`{x, y, width, height}`).
 * A rectangle that leaves the image is clipped back into it; a degenerate or
 * non-finite one returns `null`, so the viewer keeps its own camera instead of
 * jumping at a number the server should not have sent.
 */
export function normalizeSessionImageRegion(region: {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}): NormalizedImageRegion | null {
  const { x, y, width, height } = region;
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return null;
  }
  const x0 = Math.min(1, Math.max(0, x));
  const y0 = Math.min(1, Math.max(0, y));
  const x1 = Math.min(1, Math.max(0, x + width));
  const y1 = Math.min(1, Math.max(0, y + height));
  if (x1 <= x0 || y1 <= y0) return null;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/** The region's pixel rectangle in an image of `imageWidth x imageHeight`. */
export function normalizedRegionToPixels(
  region: NormalizedImageRegion,
  imageWidth: number,
  imageHeight: number,
): { col: number; row: number; width: number; height: number } {
  return {
    col: region.x * imageWidth,
    row: region.y * imageHeight,
    width: region.width * imageWidth,
    height: region.height * imageHeight,
  };
}

/**
 * The zoom and pan that fill the viewport with `region`.
 *
 * At `zoom === 1` the image is drawn `object-fit: contain` and centred, so a
 * normalized point `(u, v)` of the image sits at `((u - 0.5) * fittedWidth,
 * (v - 0.5) * fittedHeight)` viewport-local pixels from the centre before the
 * transform. Scaling by `zoom` and translating by `pan` puts the region's
 * centre under the viewport centre at the largest zoom that still fits it.
 * Returns `null` when the frame or the region cannot be measured (a pane that
 * is not laid out yet), so the caller keeps its camera and can retry.
 */
export function imageViewportStateForRegion(
  region: NormalizedImageRegion,
  dims: ImageViewportDimensions,
): ImageViewportState | null {
  if (dims.viewportWidth <= 0 || dims.viewportHeight <= 0) return null;
  const fitted = fittedImageSize(dims);
  if (fitted.width <= 0 || fitted.height <= 0) return null;
  const zoom = clampImageZoom(
    Math.min(
      dims.viewportWidth / (region.width * fitted.width),
      dims.viewportHeight / (region.height * fitted.height),
    ),
  );
  const centreX = (region.x + region.width / 2 - 0.5) * fitted.width;
  const centreY = (region.y + region.height / 2 - 0.5) * fitted.height;
  const clamped = clampPan(-zoom * centreX, -zoom * centreY, zoom, dims);
  // A centred region would otherwise carry a `-0` pan into the CSS transform.
  const panX = clamped.panX === 0 ? 0 : clamped.panX;
  const panY = clamped.panY === 0 ? 0 : clamped.panY;
  return { zoom, panX, panY };
}

export function isImageViewportDefault(state: ImageViewportState): boolean {
  return (
    Math.abs(state.zoom - INITIAL_IMAGE_VIEWPORT.zoom) < 0.005 &&
    Math.abs(state.panX) < 0.5 &&
    Math.abs(state.panY) < 0.5
  );
}

export function imageViewportReducer(
  state: ImageViewportState,
  action: ImageViewportAction,
): ImageViewportState {
  switch (action.type) {
    case "reset":
      return INITIAL_IMAGE_VIEWPORT;
    case "session_apply":
      return action.state;
    case "zoom_at":
      return zoomAroundPoint(
        state,
        action.zoom,
        action.focalX ?? 0,
        action.focalY ?? 0,
        action.dims,
      );
    case "zoom_by":
      if (!Number.isFinite(action.factor) || action.factor <= 0) return state;
      return zoomAroundPoint(
        state,
        state.zoom * action.factor,
        action.focalX ?? 0,
        action.focalY ?? 0,
        action.dims,
      );
    case "step_zoom":
      return zoomAroundPoint(
        state,
        stepImageZoom(state.zoom, action.direction),
        0,
        0,
        action.dims,
      );
    case "pan_by": {
      if (action.dx === 0 && action.dy === 0) return state;
      const clamped = clampPan(
        state.panX + action.dx,
        state.panY + action.dy,
        state.zoom,
        action.dims,
      );
      if (clamped.panX === state.panX && clamped.panY === state.panY) {
        return state;
      }
      return {
        zoom: state.zoom,
        panX: clamped.panX,
        panY: clamped.panY,
      };
    }
    case "pinch": {
      const clampedPan = clampPan(
        state.panX + action.dx,
        state.panY + action.dy,
        state.zoom,
        action.dims,
      );
      const panned: ImageViewportState = {
        zoom: state.zoom,
        panX: clampedPan.panX,
        panY: clampedPan.panY,
      };
      if (!Number.isFinite(action.scaleFactor) || action.scaleFactor <= 0) {
        return panned;
      }
      return zoomAroundPoint(
        panned,
        panned.zoom * action.scaleFactor,
        action.focalX,
        action.focalY,
        action.dims,
      );
    }
    case "toggle_double_click":
      if (!isImageViewportDefault(state)) {
        return INITIAL_IMAGE_VIEWPORT;
      }
      return zoomAroundPoint(
        state,
        DOUBLE_CLICK_IMAGE_ZOOM,
        action.focalX,
        action.focalY,
        action.dims,
      );
    case "clamp": {
      const clamped = clampPan(state.panX, state.panY, state.zoom, action.dims);
      if (clamped.panX === state.panX && clamped.panY === state.panY) {
        return state;
      }
      return {
        zoom: state.zoom,
        panX: clamped.panX,
        panY: clamped.panY,
      };
    }
  }
}
