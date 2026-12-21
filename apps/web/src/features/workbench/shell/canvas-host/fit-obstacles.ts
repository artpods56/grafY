import type { ScreenBox } from "../../cell-canvas/cell-fit-clearance";
import { SIDE_PANEL_ELEMENT_ID } from "../panels/panel-state";
import {
  CANVAS_FIT_CLEARANCE_SELECTOR,
  CANVAS_FIT_SNAP_ATTR,
} from "./canvas-dom-contract";

/** The phone layouts, matching the chrome's own breakpoints. */
export const COMPACT_CANVAS_QUERY = "(max-width: 720px), (max-height: 500px)";

/** Match the framing chosen when opening a named graph from the outline. */
export const GRAPH_FOCUS = { padding: 0.22, maxZoom: 1.15 } as const;

/** Everything a fit keeps clear of: tagged chrome, and the page's header. */
const FIT_OBSTACLE_SELECTOR = `${CANVAS_FIT_CLEARANCE_SELECTOR}, header`;

/**
 * The screen boxes of `elements` that cover the canvas. A header counts only
 * while it is fixed (the app's mobile header); one in the page flow sits above
 * the canvas, not over it. An element with no size is not drawn.
 */
export function fitObstacleBoxes(
  elements: Iterable<Element>,
  positionOf: (element: Element) => string = (element) =>
    window.getComputedStyle(element).position,
): ScreenBox[] {
  const boxes: ScreenBox[] = [];
  for (const element of elements) {
    if (element.tagName === "HEADER" && positionOf(element) !== "fixed") {
      continue;
    }
    const rect = element.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    // A row can lower its sheet and focus a graph in one gesture. Fit against
    // the destination, even while the sheet is sliding out of the way.
    const snap = Number(element.getAttribute(CANVAS_FIT_SNAP_ATTR));
    if (snap > 0 && snap <= 1 && element.parentElement) {
      const frame = element.parentElement.getBoundingClientRect();
      if (frame.height > 0) {
        boxes.push({
          left: rect.left,
          top: frame.bottom - frame.height * snap,
          right: rect.right,
          bottom: frame.bottom,
        });
        continue;
      }
    }
    boxes.push({
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
    });
  }
  return boxes;
}

/** The Project frame's side panel while it is open over the canvas. */
const OPEN_SIDE_PANEL_SELECTOR = `#${SIDE_PANEL_ELEMENT_ID}:not([data-state="closed"])`;

/**
 * What floats over the canvas, as it is laid out now. On a phone that is
 * everything tagged `data-canvas-fit-clearance`, plus the app's fixed mobile
 * header: the chrome covers a third of the canvas. On a larger screen the
 * fit's padding clears the small chrome, and only the open side panel, which
 * slides over the canvas's start edge, is in the way. Null when nothing is.
 */
export function fitObstacles(): ScreenBox[] | null {
  if (window.matchMedia(COMPACT_CANVAS_QUERY).matches) {
    return fitObstacleBoxes(document.querySelectorAll(FIT_OBSTACLE_SELECTOR));
  }
  const panel = fitObstacleBoxes(
    document.querySelectorAll(OPEN_SIDE_PANEL_SELECTOR),
  );
  return panel.length > 0 ? panel : null;
}

function boxesOverlap(a: ScreenBox, b: ScreenBox): boolean {
  return (
    a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom
  );
}

/** A width change clipped a graph that was fully inside the old canvas. */
export function graphNeedsRefit(
  graph: ScreenBox,
  previous: { width: number; height: number },
  canvas: ScreenBox,
  obstacles: readonly ScreenBox[] | null,
): boolean {
  // Compare relative to the canvas origin. The activity bar can move too.
  if (
    graph.left < canvas.left ||
    graph.top < canvas.top ||
    graph.right - canvas.left > previous.width ||
    graph.bottom - canvas.top > previous.height
  ) {
    return false;
  }
  return (
    graph.right > canvas.right ||
    graph.bottom > canvas.bottom ||
    Boolean(obstacles?.some((box) => boxesOverlap(box, graph)))
  );
}

/**
 * The band of the canvas a person can see between the chrome over its top
 * and bottom edges (the open sheet, the selection action bar). If the chrome
 * leaves nothing, the whole canvas counts.
 */
export function visibleBand(
  canvas: ScreenBox,
  obstacles: readonly ScreenBox[] | null,
): { top: number; bottom: number } {
  let { top, bottom } = canvas;
  const middle = (canvas.top + canvas.bottom) / 2;
  for (const box of obstacles ?? []) {
    if (!boxesOverlap(box, canvas)) continue;
    // Chrome that reaches an edge (a sheet, the bottom bar) trims that edge
    // however tall it is; other chrome trims the edge it is nearer.
    if (box.bottom >= canvas.bottom || box.top >= middle) {
      bottom = Math.min(bottom, box.top);
    } else if (box.top <= canvas.top || box.bottom <= middle) {
      top = Math.max(top, box.bottom);
    }
  }
  return bottom > top
    ? { top, bottom }
    : { top: canvas.top, bottom: canvas.bottom };
}

/**
 * How far, in screen pixels, to move the view down (positive) or up so the
 * card sits inside the visible band with `margin` to spare: what selection on
 * a phone does so the card is not under the action bar (§4 F11). Zero when it
 * already shows; a card taller than the band keeps its top in view.
 */
export function revealShift(
  card: { top: number; bottom: number },
  band: { top: number; bottom: number },
  margin = 12,
): number {
  const top = band.top + margin;
  const bottom = band.bottom - margin;
  if (card.top < top) return card.top - top;
  if (card.bottom > bottom) {
    // Never push the card's top out of the band to show its bottom.
    return Math.min(card.bottom - bottom, card.top - top);
  }
  return 0;
}
