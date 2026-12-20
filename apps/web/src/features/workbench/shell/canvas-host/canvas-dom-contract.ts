/**
 * The DOM attributes the shell reads from, or writes for, the cell canvas.
 *
 * `CellCanvas` and its cards own these attributes; the shell only hit-tests
 * against them (the context menu, a wire dropped on the pane, a Library drop)
 * or tags its own chrome with them (fit clearance, chrome that is not canvas).
 * Naming each one here keeps the shell from spelling a selector twice, and a
 * test pins the spelling to what the canvas renders.
 */

/** The canvas pane itself (`CellCanvas`'s root). */
export const CELL_CANVAS_ATTR = "data-cell-canvas";
/** Chrome drawn over the canvas: not canvas, so no canvas menu or drop. */
export const CELL_CANVAS_CHROME_ATTR = "data-cell-canvas-chrome";
/** Chrome a fit, Show on canvas and placement keep clear of on a phone. */
export const CANVAS_FIT_CLEARANCE_ATTR = "data-canvas-fit-clearance";
/** The fraction of the frame a bottom sheet will cover once it settles. */
export const CANVAS_FIT_SNAP_ATTR = "data-canvas-fit-snap";
/** A card on the canvas, and the id it carries. */
export const CELL_CARD_ATTR = "data-cell-card";
export const CELL_CARD_ID_ATTR = "data-card-id";
/** Over the canvas, a plain wheel does not pan it (`use-cell-viewport.ts`). */
export const CELL_NOWHEEL_ATTR = "data-cell-nowheel";
/** A row in a card's list that a touch pans through instead of pressing. */
export const CELL_TOUCH_PAN_ATTR = "data-cell-touch-pan";
/** The three things on a pipe that name its edge id as their value. */
export const EDGE_SELECTOR_PILL_ATTR = "data-edge-selector-pill";
export const DOCKED_JOIN_ATTR = "data-docked-join";
export const PIPE_HIT_ATTR = "data-pipe-hit";
/**
 * An input row a Library drag can drop onto. The drop hit-test
 * (`artifacts/artifact-drop-hit-test.ts`) reads this, the portal flag and the
 * canvas flag; it may not import the shell, so the contract test pins its
 * spelling instead.
 */
export const INPUT_NODE_ID_ATTR = "data-input-node-id";
/** A Base UI portal: a popup over the canvas, never the canvas under it. */
export const BASE_UI_PORTAL_ATTR = "data-base-ui-portal";

function flagSelector(attribute: string): string {
  return `[${attribute}="true"]`;
}

export const CELL_CANVAS_SELECTOR = flagSelector(CELL_CANVAS_ATTR);
export const CELL_CANVAS_CHROME_SELECTOR = flagSelector(
  CELL_CANVAS_CHROME_ATTR,
);
export const CANVAS_FIT_CLEARANCE_SELECTOR = flagSelector(
  CANVAS_FIT_CLEARANCE_ATTR,
);
export const CELL_CARD_SELECTOR = flagSelector(CELL_CARD_ATTR);

/** Spread on shell chrome that sits inside the canvas. */
export const canvasChromeProps = {
  [CELL_CANVAS_CHROME_ATTR]: "true",
} as const;

/** Spread on chrome inside the canvas that a plain wheel must not pan through. */
export const canvasNoWheelProps = {
  [CELL_NOWHEEL_ATTR]: "true",
} as const;

/** Spread on shell chrome a phone fit keeps clear of. */
export const fitClearanceProps = {
  [CANVAS_FIT_CLEARANCE_ATTR]: "true",
} as const;

/** Whether `element` is inside the canvas pane and not on chrome over it. */
export function isOnCanvasPane(element: Element | null): boolean {
  if (!element?.closest(CELL_CANVAS_SELECTOR)) return false;
  return element.closest(CELL_CANVAS_CHROME_SELECTOR) === null;
}
