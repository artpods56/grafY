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
/** A card on the canvas, and the id it carries. */
export const CELL_CARD_ATTR = "data-cell-card";
export const CELL_CARD_ID_ATTR = "data-card-id";
/** A row in a card's list that a touch pans through instead of pressing. */
export const CELL_TOUCH_PAN_ATTR = "data-cell-touch-pan";
/** The three things on a pipe that name its edge id as their value. */
export const EDGE_SELECTOR_PILL_ATTR = "data-edge-selector-pill";
export const DOCKED_JOIN_ATTR = "data-docked-join";
export const PIPE_HIT_ATTR = "data-pipe-hit";
/** An input row a Library drag can drop onto. */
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
export const CELL_TOUCH_PAN_SELECTOR = flagSelector(CELL_TOUCH_PAN_ATTR);
export const EDGE_SELECTOR_PILL_SELECTOR = `[${EDGE_SELECTOR_PILL_ATTR}]`;
export const DOCKED_JOIN_SELECTOR = `[${DOCKED_JOIN_ATTR}]`;
export const PIPE_HIT_SELECTOR = `[${PIPE_HIT_ATTR}]`;
export const INPUT_NODE_ID_SELECTOR = `[${INPUT_NODE_ID_ATTR}]`;
export const BASE_UI_PORTAL_SELECTOR = `[${BASE_UI_PORTAL_ATTR}]`;

/** Spread on shell chrome that sits inside the canvas. */
export const canvasChromeProps = {
  [CELL_CANVAS_CHROME_ATTR]: "true",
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
