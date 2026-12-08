import {
  CELL_CARD_ID_ATTR,
  CELL_CARD_SELECTOR,
  DOCKED_JOIN_ATTR,
  EDGE_SELECTOR_PILL_ATTR,
  PIPE_HIT_ATTR,
  isOnCanvasPane,
} from "../canvas-host/canvas-dom-contract";

/**
 * What a right-click on the canvas landed on. The canvas menu opens on the
 * thing under the pointer: a node, the multi-selection's frame, an edge, or
 * the empty pane.
 */
export type CanvasMenuTarget =
  | { kind: "pane" }
  | { kind: "node"; nodeId: string }
  | { kind: "selection" }
  | { kind: "edge"; edgeId: string };

export interface CanvasMenuRequest {
  /** Viewport coordinates the menu opens at. */
  point: { x: number; y: number };
  target: CanvasMenuTarget;
  /** Where focus goes when the menu closes: where it was before it opened. */
  returnFocus?: HTMLElement | null;
  /** A long press: the menu opens as an action sheet of 48px rows (§4 F13). */
  touch?: boolean;
}

/**
 * Places where the browser's own menu is the useful one: text a person can
 * copy, paste or spell-check. The canvas menu never covers those.
 */
const NATIVE_MENU_SELECTOR =
  'input, textarea, select, [contenteditable=""], [contenteditable="true"]';

export function wantsNativeMenu(element: Element): boolean {
  return element.closest(NATIVE_MENU_SELECTOR) !== null;
}

/** The canvas thing under `element`, or null for chrome that sits on the canvas. */
export function canvasMenuTarget(element: Element): CanvasMenuTarget | null {
  if (!isOnCanvasPane(element)) return null;
  const card = element.closest<HTMLElement>(CELL_CARD_SELECTOR);
  if (card) {
    const nodeId = card.getAttribute(CELL_CARD_ID_ATTR);
    return nodeId ? { kind: "node", nodeId } : null;
  }
  // A pipe's selector pill, its docked join and its hit path each carry the
  // edge id as the attribute's value.
  for (const attribute of [
    EDGE_SELECTOR_PILL_ATTR,
    DOCKED_JOIN_ATTR,
    PIPE_HIT_ATTR,
  ]) {
    const part = element.closest<HTMLElement>(`[${attribute}]`);
    if (!part) continue;
    const edgeId = part.getAttribute(attribute);
    return edgeId ? { kind: "edge", edgeId } : null;
  }
  return { kind: "pane" };
}
