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
export type AreaHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
export type AreaHit = AreaHandle | "inside" | "pan" | "new";

type AreaDrag = {
  pointerId: number;
  start: Point;
  from: TiffWindow | null;
  hit: AreaHandle | "inside" | "new";
};

export type AreaDraft =
  | { phase: "loading"; page: number; seed: TiffWindow | null }
  | {
      phase: "ready";
      page: number;
      bounds: TiffWindow;
      frame: TiffWindow;
      /** null = whole */
      window: TiffWindow | null;
      /** What an interrupted drag goes back to. */
      kept: TiffWindow | null;
      /** The last rectangle before "whole", so the button can bring it back. */
      previous: TiffWindow | null;
      drag: AreaDrag | null;
    };

export type AreaAction =
  | { type: "ready"; page: number; bounds: TiffWindow; frame: TiffWindow }
  | { type: "page"; page: number; seed: TiffWindow | null }
  | {
      type: "press";
      pointerId: number;
      at: Point;
      hit: AreaHandle | "inside" | "new";
    }
  | { type: "drag" | "release"; pointerId: number; at: Point }
  | { type: "interrupt"; pointerId?: number }
  | { type: "toggleWhole" }
  | { type: "set"; field: "col" | "row" | "width" | "height"; value: number }
  | { type: "nudge"; dx: number; dy: number; resize: boolean };
const right = (w: TiffWindow) => w.col + w.width;
const bottom = (w: TiffWindow) => w.row + w.height;

function bounded(w: TiffWindow, b: TiffWindow): TiffWindow {
  const width = clamp(w.width, 1, b.width),
    height = clamp(w.height, 1, b.height);
  return {
    page: b.page,
    width,
    height,
    col: clamp(w.col, b.col, right(b) - width),
    row: clamp(w.row, b.row, bottom(b) - height),
  };
}

export function defaultArea(frame: TiffWindow, bounds: TiffWindow) {
  const width = Math.max(1, Math.round(frame.width / 2)),
    height = Math.max(1, Math.round(frame.height / 2));
  return bounded(
    {
      ...frame,
      width,
      height,
      col: frame.col + Math.floor((frame.width - width) / 2),
      row: frame.row + Math.floor((frame.height - height) / 2),
    },
    bounds,
  );
}

function adjust(
  from: TiffWindow,
  b: TiffWindow,
  hit: AreaHandle | "inside",
  dx: number,
  dy: number,
) {
  const w = bounded(from, b);
  if (hit === "inside")
    return bounded({ ...w, col: w.col + dx, row: w.row + dy }, b);
  const col = hit.includes("w")
    ? clamp(w.col + dx, b.col, right(w) - 1)
    : w.col;
  const row = hit.includes("n")
    ? clamp(w.row + dy, b.row, bottom(w) - 1)
    : w.row;
  const x = hit.includes("e")
    ? clamp(right(w) + dx, col + 1, right(b))
    : right(w);
  const y = hit.includes("s")
    ? clamp(bottom(w) + dy, row + 1, bottom(b))
    : bottom(w);
  return { page: b.page, col, row, width: x - col, height: y - row };
}

function dragged({ hit, start, from }: AreaDrag, at: Point, b: TiffWindow) {
  if (hit !== "new" && from)
    return adjust(
      from,
      b,
      hit,
      Math.round(at.x - start.x),
      Math.round(at.y - start.y),
    );
  const x = clamp(Math.round(at.x), b.col, right(b)),
    y = clamp(Math.round(at.y), b.row, bottom(b));
  const sx = Math.round(start.x),
    sy = Math.round(start.y);
  return bounded(
    {
      page: b.page,
      col: Math.min(x, sx),
      row: Math.min(y, sy),
      width: Math.abs(x - sx),
      height: Math.abs(y - sy),
    },
    b,
  );
}

export function reduceArea(state: AreaDraft, action: AreaAction): AreaDraft {
  if (action.type === "page")
    return { phase: "loading", page: action.page, seed: action.seed };
  if (action.type === "ready") {
    const { bounds, frame, page } = action;
    if (page !== state.page) return state;
    if (state.phase === "ready") return { ...state, bounds, frame };
    const window = state.seed?.page === page ? state.seed : null;
    return {
      phase: "ready",
      page,
      bounds,
      frame,
      window,
      kept: window,
      previous: null,
      drag: null,
    };
  }
  if (state.phase === "loading") return state;
  const { drag, bounds: b, window: w, frame } = state;
  switch (action.type) {
    case "interrupt":
      if (
        !drag ||
        (action.pointerId !== undefined && action.pointerId !== drag.pointerId)
      )
        return state;
      return { ...state, window: state.kept, drag: null };
    case "release":
    case "drag": {
      if (!drag || action.pointerId !== drag.pointerId) return state;
      const window = dragged(drag, action.at, b);
      return action.type === "release"
        ? { ...state, window, kept: window, drag: null }
        : { ...state, window };
    }
    case "press": {
      const { hit, pointerId, at } = action;
      if (drag || (hit !== "new" && !w)) return state;
      if (
        hit === "new" &&
        (at.x < b.col || at.y < b.row || at.x > right(b) || at.y > bottom(b))
      )
        return state;
      return { ...state, drag: { pointerId, hit, start: at, from: w } };
    }
  }
  if (drag) return state;
  let next: TiffWindow;
  switch (action.type) {
    case "toggleWhole":
      if (w) return { ...state, previous: w, window: null, kept: null };
      next = state.previous ?? defaultArea(frame, b);
      break;
    case "nudge":
      next = w
        ? adjust(
            w,
            b,
            action.resize ? "se" : "inside",
            Math.round(action.dx),
            Math.round(action.dy),
          )
        : defaultArea(frame, b);
      break;
    case "set": {
      if (!Number.isFinite(action.value)) return state;
      const current = w ? bounded(w, b) : defaultArea(frame, b);
      const field = action.field;
      const value = Math.round(action.value);
      if (field === "col" || field === "row")
        next = bounded({ ...current, [field]: value }, b);
      else
        next = {
          ...current,
          [field]: clamp(
            value,
            1,
            field === "width"
              ? right(b) - current.col
              : bottom(b) - current.row,
          ),
        };
      break;
    }
  }
  return { ...state, window: next, kept: next };
}

export function areaProblem(draft: AreaDraft) {
  if (draft.phase === "loading") return "loading";
  const { window: w, frame: f, bounds } = draft;
  if (!w) return null;
  if (!withinArea(w, bounds)) return "outside-page";
  if (
    w.col >= right(f) ||
    w.row >= bottom(f) ||
    right(w) <= f.col ||
    bottom(w) <= f.row
  )
    return "outside-map";
  return null;
}

export type Camera = Size & { x: number; y: number; scale: number };
export function toSurface(w: TiffWindow, c: Camera) {
  return {
    left: w.col * c.scale + c.x,
    top: w.row * c.scale + c.y,
    right: right(w) * c.scale + c.x,
    bottom: bottom(w) * c.scale + c.y,
  };
}
export function areaHit(
  area: TiffWindow | null,
  { x, y }: Point,
  c: Camera,
  coarse: boolean,
): AreaHit {
  if (!area) return "new";
  const { left: l, top: t, right: r, bottom: b } = toSurface(area, c);
  const inside = x >= l && x <= r && y >= t && y <= b;
  if (inside && l < 0 && t < 0 && r > c.width && b > c.height) return "pan";
  const corner = coarse ? 22 : 11,
    edge = coarse ? 14 : 6;
  const minResizeSize = coarse ? 2 * corner + 1 : 28;
  if (inside && Math.min(r - l, b - t) < minResizeSize) return "inside";
  const dx = Math.min(Math.abs(x - l), Math.abs(x - r)),
    dy = Math.min(Math.abs(y - t), Math.abs(y - b));
  const horizontal = x <= (l + r) / 2 ? "w" : "e",
    vertical = y <= (t + b) / 2 ? "n" : "s";
  if (dx <= corner && dy <= corner) return `${vertical}${horizontal}`;
  if (dx <= edge && y >= t && y <= b) return horizontal;
  if (dy <= edge && x >= l && x <= r) return vertical;
  return inside ? "inside" : "new";
}
export function stripPosition(area: TiffWindow, strip: Size, c: Camera) {
  const { left, right, top, bottom } = toSurface(area, c);
  const last = c.height - strip.height - 8;
  const above = top - strip.height - 8;
  return {
    left: Math.max(
      8,
      Math.min((left + right - strip.width) / 2, c.width - strip.width - 8),
    ),
    top: Math.max(
      8,
      bottom + 8 <= last
        ? bottom + 8
        : above >= 8
          ? Math.min(last, above)
          : last,
    ),
  };
}
