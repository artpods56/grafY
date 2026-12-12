/**
 * Where a pane dragged by its header would land, from the pointer and the
 * panes' boxes, and the press → drag → drop gesture itself. The renderer draws
 * `previewRect` and hands `target` to the Stage's `move_pane` action on
 * release. This module imports no React or DOM.
 *
 * Every rect is a fraction of the Stage's split area, 0..1 on each axis, as
 * `layoutSplitTree` gives them; the pointer and container size are pixels.
 */

import type { PaneDropSide, StageDropTarget } from "./stage-types";

export interface StageDropRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface StageDropInput {
  readonly containerWidth: number;
  readonly containerHeight: number;
  readonly panes: readonly {
    readonly paneId: string;
    readonly rect: StageDropRect;
  }[];
  readonly draggedPaneId: string;
  readonly pointerX: number;
  readonly pointerY: number;
}

export interface StageDropPreview {
  readonly target: StageDropTarget;
  readonly previewRect: StageDropRect;
  readonly label: string;
}

/** The band along the Stage's outer edge that docks a pane across the whole side. */
export const OUTER_EDGE_PX = 24;
/** A narrow Stage keeps most of its area for pane drops: the band shrinks with it. */
const OUTER_EDGE_SHARE = 0.08;
/** Within this share of a pane's edge, a drop docks beside it instead of swapping. */
export const EDGE_BAND = 0.28;
/** A pane docked along a whole Stage edge, as the reducer opens it. */
const ROOT_PREVIEW_SHARE = 0.35;

const ROOT_LABEL: Readonly<Record<PaneDropSide, string>> = {
  left: "Dock full left",
  right: "Dock full right",
  top: "Dock across top",
  bottom: "Dock across bottom",
};

const PANE_LABEL: Readonly<Record<PaneDropSide, string>> = {
  left: "Move left",
  right: "Move right",
  top: "Move above",
  bottom: "Move below",
};

/**
 * The drop under the pointer, or null where a release would change nothing:
 * outside every pane, or on the dragged pane itself away from the Stage edge.
 */
export function resolveStageDropTarget(
  input: StageDropInput,
): StageDropPreview | null {
  const { containerWidth: width, containerHeight: height } = input;
  if (width <= 0 || height <= 0) return null;
  const { pointerX: x, pointerY: y } = input;
  if (x < 0 || y < 0 || x > width || y > height) return null;

  if (input.panes.length >= 2) {
    const band = Math.min(
      OUTER_EDGE_PX,
      OUTER_EDGE_SHARE * Math.min(width, height),
    );
    const side = closestSide(x, width - x, y, height - y);
    if (side.distance <= band) {
      return {
        target: { kind: "root", side: side.side },
        previewRect: rootPreviewRect(side.side, input.panes.length),
        label: ROOT_LABEL[side.side],
      };
    }
  }

  const hit = input.panes.find(({ rect }) => {
    const left = rect.x * width;
    const top = rect.y * height;
    return (
      x >= left &&
      x <= left + rect.w * width &&
      y >= top &&
      y <= top + rect.h * height
    );
  });
  if (!hit || hit.paneId === input.draggedPaneId) return null;
  const paneWidth = hit.rect.w * width;
  const paneHeight = hit.rect.h * height;
  if (paneWidth <= 0 || paneHeight <= 0) return null;
  const nx = (x - hit.rect.x * width) / paneWidth;
  const ny = (y - hit.rect.y * height) / paneHeight;
  const side = closestSide(nx, 1 - nx, ny, 1 - ny);
  if (side.distance < EDGE_BAND) {
    return {
      target: { kind: "pane", paneId: hit.paneId, zone: side.side },
      previewRect: halfOf(hit.rect, side.side),
      label: PANE_LABEL[side.side],
    };
  }
  return {
    target: { kind: "pane", paneId: hit.paneId, zone: "center" },
    previewRect: hit.rect,
    label: "Swap panes",
  };
}

/** The nearest of four edge distances; ties go left, right, top, bottom. */
function closestSide(
  left: number,
  right: number,
  top: number,
  bottom: number,
): { readonly side: PaneDropSide; readonly distance: number } {
  let best: { side: PaneDropSide; distance: number } = {
    side: "left",
    distance: left,
  };
  if (right < best.distance) best = { side: "right", distance: right };
  if (top < best.distance) best = { side: "top", distance: top };
  if (bottom < best.distance) best = { side: "bottom", distance: bottom };
  return best;
}

/**
 * The strip a pane docked along a whole Stage edge takes: half the Stage when
 * it joins one other pane, a {@link ROOT_PREVIEW_SHARE} strip otherwise.
 */
function rootPreviewRect(side: PaneDropSide, paneCount: number): StageDropRect {
  const share = paneCount === 2 ? 0.5 : ROOT_PREVIEW_SHARE;
  switch (side) {
    case "left":
      return { x: 0, y: 0, w: share, h: 1 };
    case "right":
      return { x: 1 - share, y: 0, w: share, h: 1 };
    case "top":
      return { x: 0, y: 0, w: 1, h: share };
    case "bottom":
      return { x: 0, y: 1 - share, w: 1, h: share };
  }
}

/** The half of `rect` on `side`: where a pane docked beside it would sit. */
function halfOf(rect: StageDropRect, side: PaneDropSide): StageDropRect {
  switch (side) {
    case "left":
      return { ...rect, w: rect.w / 2 };
    case "right":
      return { ...rect, x: rect.x + rect.w / 2, w: rect.w / 2 };
    case "top":
      return { ...rect, h: rect.h / 2 };
    case "bottom":
      return { ...rect, y: rect.y + rect.h / 2, h: rect.h / 2 };
  }
}

// --- The drag gesture ---------------------------------------------------------

/** A press turns into a drag once the pointer has moved this far. */
export const DRAG_THRESHOLD_PX = 6;

/**
 * One pane-drag gesture. A press on a header is only `pressed` until the
 * pointer travels {@link DRAG_THRESHOLD_PX}, so a click on the header stays a
 * click; `dragging` holds the drop the pointer is over right now, if any.
 */
export type PaneDragState =
  | { readonly kind: "idle" }
  | {
      readonly kind: "pressed";
      readonly paneId: string;
      readonly pointerId: number;
      readonly startX: number;
      readonly startY: number;
    }
  | {
      readonly kind: "dragging";
      readonly paneId: string;
      readonly pointerId: number;
      readonly preview: StageDropPreview | null;
    };

export const IDLE_PANE_DRAG: PaneDragState = { kind: "idle" };

export type PaneDragAction =
  | {
      readonly kind: "press";
      readonly paneId: string;
      readonly pointerId: number;
      readonly x: number;
      readonly y: number;
    }
  /** The adapter measures the panes and resolves `preview` for this point. */
  | {
      readonly kind: "move";
      readonly pointerId: number;
      readonly x: number;
      readonly y: number;
      readonly preview: StageDropPreview | null;
    }
  | { readonly kind: "release"; readonly pointerId: number }
  | { readonly kind: "cancel" };

export type PaneDragEffect = {
  readonly kind: "move_pane";
  readonly paneId: string;
  readonly target: StageDropTarget;
};

export function reducePaneDrag(
  state: PaneDragState,
  action: PaneDragAction,
  exec: (effect: PaneDragEffect) => void,
): PaneDragState {
  switch (action.kind) {
    case "press":
      if (state.kind !== "idle") return state;
      return {
        kind: "pressed",
        paneId: action.paneId,
        pointerId: action.pointerId,
        startX: action.x,
        startY: action.y,
      };
    case "move": {
      if (state.kind === "idle" || state.pointerId !== action.pointerId) {
        return state;
      }
      if (state.kind === "pressed") {
        const travelled = Math.hypot(
          action.x - state.startX,
          action.y - state.startY,
        );
        if (travelled < DRAG_THRESHOLD_PX) return state;
      }
      if (
        state.kind === "dragging" &&
        samePreview(state.preview, action.preview)
      ) {
        return state;
      }
      return {
        kind: "dragging",
        paneId: state.paneId,
        pointerId: state.pointerId,
        preview: action.preview,
      };
    }
    case "release":
      if (state.kind === "idle" || state.pointerId !== action.pointerId) {
        return state;
      }
      if (state.kind === "dragging" && state.preview !== null) {
        exec({
          kind: "move_pane",
          paneId: state.paneId,
          target: state.preview.target,
        });
      }
      return IDLE_PANE_DRAG;
    case "cancel":
      return state.kind === "idle" ? state : IDLE_PANE_DRAG;
    default: {
      const exhaustive: never = action;
      return exhaustive;
    }
  }
}

/** Two previews draw the same overlay and drop in the same place. */
function samePreview(
  a: StageDropPreview | null,
  b: StageDropPreview | null,
): boolean {
  if (a === null || b === null) return a === b;
  const ta = a.target;
  const tb = b.target;
  if (ta.kind === "root") {
    if (tb.kind !== "root" || ta.side !== tb.side) return false;
  } else if (
    tb.kind !== "pane" ||
    ta.paneId !== tb.paneId ||
    ta.zone !== tb.zone
  ) {
    return false;
  }
  return (
    a.previewRect.x === b.previewRect.x &&
    a.previewRect.y === b.previewRect.y &&
    a.previewRect.w === b.previewRect.w &&
    a.previewRect.h === b.previewRect.h
  );
}
