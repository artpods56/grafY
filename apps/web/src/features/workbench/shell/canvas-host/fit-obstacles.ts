import type { ScreenBox } from "../../cell-canvas/cell-fit-clearance";
import { CANVAS_FIT_CLEARANCE_SELECTOR } from "./canvas-dom-contract";

/** The phone layouts, matching the chrome's own breakpoints. */
export const COMPACT_CANVAS_QUERY = "(max-width: 720px), (max-height: 500px)";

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
    boxes.push({
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
    });
  }
  return boxes;
}

/**
 * What floats over the canvas on a phone, as it is laid out now: everything
 * tagged `data-canvas-fit-clearance`, plus the app's fixed mobile header. There
 * the chrome covers a third of the canvas, so a fit must keep clear of it; on a
 * larger screen the fit's padding already does, and this returns null.
 */
export function fitObstacles(): ScreenBox[] | null {
  if (!window.matchMedia(COMPACT_CANVAS_QUERY).matches) return null;
  return fitObstacleBoxes(document.querySelectorAll(FIT_OBSTACLE_SELECTOR));
}
