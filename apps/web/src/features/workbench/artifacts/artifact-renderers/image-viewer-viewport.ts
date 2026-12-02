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
      const panned = {
        zoom: state.zoom,
        panX: state.panX + action.dx,
        panY: state.panY + action.dy,
      };
      if (!Number.isFinite(action.scaleFactor) || action.scaleFactor <= 0) {
        const clamped = clampPan(
          panned.panX,
          panned.panY,
          panned.zoom,
          action.dims,
        );
        return { zoom: panned.zoom, panX: clamped.panX, panY: clamped.panY };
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
