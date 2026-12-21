export type Size = { width: number; height: number };
export type TiffWindow = Size & { page: number; col: number; row: number };
export {
  SINGLE_CROP_MAX_PIXELS,
  exceedsSingleCropLimit,
  pixelCount,
  numberLabel,
  areaLabel,
  singleCropError,
} from "../authoring/tiff-crop";
function record(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
function pixel(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
}
export function readTiffWindow(config: unknown): TiffWindow | null {
  if (!record(config)) return null;
  const { page, col, row, width, height } = config;
  if (
    !pixel(page) ||
    !pixel(col) ||
    !pixel(row) ||
    !pixel(width) ||
    !pixel(height) ||
    !width ||
    !height
  )
    return null;
  return { page, col, row, width, height };
}
export function withinPage(w: TiffWindow, size: Size) {
  return (
    !!readTiffWindow(w) &&
    pixel(size.width) &&
    pixel(size.height) &&
    w.col <= size.width - w.width &&
    w.row <= size.height - w.height
  );
}
export function wholePage(page: number, size: Size): TiffWindow {
  return { page, col: 0, row: 0, width: size.width, height: size.height };
}
export type Point = { x: number; y: number };
type Mode = "Draw" | "Move" | "Pan";
type Drag = {
  pointerId: number;
  start: Point;
  original: TiffWindow;
  move: boolean;
};
export type Draft = {
  mode: Mode;
  window: TiffWindow;
  lastValid: TiffWindow;
  drag: Drag | null;
};
export type Action =
  | { type: "mode"; mode: Mode }
  | { type: "whole" }
  | { type: "cancel" }
  | { type: "start" | "update" | "end"; pointerId: number; point: Point };
export function startDraft(window: TiffWindow): Draft {
  return { mode: "Draw", window, lastValid: window, drag: null };
}
export function withinArea(w: TiffWindow, bounds: TiffWindow) {
  return (
    w.page === bounds.page &&
    w.col >= bounds.col &&
    w.row >= bounds.row &&
    withinPage(
      { ...w, col: w.col - bounds.col, row: w.row - bounds.row },
      bounds,
    )
  );
}
const clamp = (n: number, min: number, max: number) =>
  Math.min(max, Math.max(min, n));
export function reduceDraft(
  state: Draft,
  action: Action,
  bounds: TiffWindow,
): Draft {
  const { drag, window } = state;
  switch (action.type) {
    case "cancel":
      return { ...state, window: state.lastValid, drag: null };
    case "whole":
      return startDraft(bounds);
    case "mode":
      return drag || (action.mode === "Move" && !withinArea(window, bounds))
        ? state
        : { ...state, mode: action.mode };
    case "start": {
      const { point: start, pointerId } = action;
      if (
        drag ||
        state.mode === "Pan" ||
        start.x < bounds.col ||
        start.y < bounds.row ||
        start.x > bounds.col + bounds.width ||
        start.y > bounds.row + bounds.height
      )
        return state;
      return {
        ...state,
        drag: {
          pointerId,
          start,
          original: window,
          move: state.mode === "Move",
        },
      };
    }
    case "update":
    case "end": {
      if (!drag || drag.pointerId !== action.pointerId) return state;
      const next = windowFromDrag(drag, action.point, bounds);
      const done = action.type === "end";
      return {
        ...state,
        window: next,
        drag: done ? null : drag,
        lastValid: done && withinArea(next, bounds) ? next : state.lastValid,
      };
    }
  }
}
function windowFromDrag(
  drag: Drag,
  point: Point,
  bounds: TiffWindow,
): TiffWindow {
  const right = bounds.col + bounds.width;
  const bottom = bounds.row + bounds.height;
  const { start, original } = drag;
  if (drag.move) {
    return {
      ...original,
      col: clamp(
        original.col + point.x - start.x,
        bounds.col,
        right - original.width,
      ),
      row: clamp(
        original.row + point.y - start.y,
        bounds.row,
        bottom - original.height,
      ),
    };
  }
  const x = clamp(point.x, bounds.col, right);
  const y = clamp(point.y, bounds.row, bottom);
  return {
    page: original.page,
    col: Math.min(start.x, x),
    row: Math.min(start.y, y),
    width: Math.abs(x - start.x),
    height: Math.abs(y - start.y),
  };
}
