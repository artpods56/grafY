/**
 * Focus view: one card, or two side by side, lifted off the canvas and laid
 * out again at a reading size.
 *
 * Which cards are focused is per-viewer navigation, not document state: it
 * lives in the `focus` query parameter (`?focus=<cardId>` or
 * `?focus=<a>,<b>`), so a phone's back gesture leaves it and a link can open
 * on it. Nothing here touches the graph document.
 *
 * A focused card is not magnified. It is rendered again with a box that fills
 * its pane at the reading scale, so a table shows more rows, a TIFF more of
 * the page and a config form its fields at a size a person can read.
 */

import { CELL_SIZE } from "./cell-model";

export const FOCUS_PARAM = "focus";
export const MAX_FOCUSED_CARDS = 2;

/** The reading scales the focus view's zoom control steps through. */
export const FOCUS_SCALE_STEPS = [1, 1.25, 1.5, 1.75, 2, 2.5, 3] as const;
export const MIN_FOCUS_SCALE = 1;
export const MAX_FOCUS_SCALE = 3;

/**
 * The default scale never goes past this, however wide the pane: 9px card
 * type reads at 13.5px, a 25px row at 37.5px. The + step goes further.
 */
const DEFAULT_FOCUS_SCALE_CEILING = 1.5;

/**
 * The narrowest card, in world pixels, the default scale leaves a pane: a
 * card's two config columns and its port labels need about this much.
 */
const MIN_FOCUS_WORLD_WIDTH = 280;

/**
 * The widest a form or prose card grows, in cells (600 world px), unless it
 * is already wider on the canvas: two config columns stretched across a
 * desktop are harder to read, not easier.
 */
const FORM_MAX_WIDTH_CELLS = 24;

/** The smallest focused card, in cells, whatever the pane. */
const MIN_FOCUS_WIDTH_CELLS = 8;
const MIN_FOCUS_HEIGHT_CELLS = 6;

/** The card ids a `focus` parameter names: unique, non-empty, at most two. */
export function parseFocusParam(value: string | null): string[] {
  if (!value) return [];
  const ids: string[] = [];
  for (const part of value.split(",")) {
    const id = part.trim();
    if (id && !ids.includes(id)) ids.push(id);
    if (ids.length === MAX_FOCUSED_CARDS) break;
  }
  return ids;
}

/**
 * The cards to focus when a person asks to focus `cardId` with `selected`
 * held: the pair when the card is one of exactly two selected, else the card.
 */
export function focusTargets(
  cardId: string,
  selected: ReadonlySet<string>,
): string[] {
  if (selected.size === MAX_FOCUSED_CARDS && selected.has(cardId)) {
    return [cardId, ...[...selected].filter((id) => id !== cardId)];
  }
  return [cardId];
}

/**
 * Adds `cardId` as the compared card: beside a single focused card, or in
 * place of the second of two.
 */
export function focusCompare(
  current: readonly string[],
  cardId: string,
): string[] {
  const [first] = current;
  if (first === undefined) return [cardId];
  if (first === cardId) return [...current];
  return [first, cardId];
}

/** Drops one pane; dropping the last one leaves focus. */
export function focusDrop(
  current: readonly string[],
  cardId: string,
): string[] {
  return current.filter((id) => id !== cardId);
}

/**
 * The scale a pane opens at: the largest step up to 1.5× that still leaves
 * the card {@link MIN_FOCUS_WORLD_WIDTH} world pixels wide. A phone gets
 * 1.25×, a desktop pane 1.5×.
 */
export function defaultFocusScale(paneWidth: number): number {
  let chosen: number = MIN_FOCUS_SCALE;
  for (const step of FOCUS_SCALE_STEPS) {
    if (step > DEFAULT_FOCUS_SCALE_CEILING) break;
    if (paneWidth / step >= MIN_FOCUS_WORLD_WIDTH) chosen = step;
  }
  return chosen;
}

/** The next zoom step up or down from `scale`, staying on the step list. */
export function stepFocusScale(scale: number, direction: 1 | -1): number {
  if (direction > 0) {
    return FOCUS_SCALE_STEPS.find((step) => step > scale) ?? scale;
  }
  let below = scale;
  for (const step of FOCUS_SCALE_STEPS) {
    if (step < scale) below = step;
  }
  return below;
}

/**
 * How a focused card takes its pane.
 *
 * - `capWidth`: a form or prose card stops at {@link FORM_MAX_WIDTH_CELLS};
 *   a table, image, TIFF or map takes the whole width.
 * - `fillHeight`: a viewer or a conversation stretches to the pane; a card
 *   laid out on a fixed lattice of rows (a node's config, a note) keeps its
 *   canvas height rather than ending in an empty slab.
 * - `boundHeight`: caps the height to the visible pane instead of keeping
 *   `canvasCard.heightCells` as a floor, so a self-contained image viewport
 *   and its bottom controls never fall below the fold.
 * - `selfZoom`: the card provides its own content zoom/pan controls, so the
 *   focus bar hides the card reading-scale controls when every open pane is
 *   self-zooming.
 */
export interface FocusFit {
  capWidth: boolean;
  fillHeight: boolean;
  boundHeight?: boolean;
  selfZoom?: boolean;
}

/** The fit for a card, from its surface kind and, for an artifact, its preview. */
export function focusFitFor(surface: {
  kind: "operator" | "artifact" | "collection" | "annotation" | "agent";
  previewKind?: string;
}): FocusFit {
  switch (surface.kind) {
    case "operator":
    case "collection":
    case "annotation":
      return { capWidth: true, fillHeight: false };
    case "agent":
      return { capWidth: true, fillHeight: true };
    case "artifact":
      if (surface.previewKind === "image" || surface.previewKind === "pdf") {
        return {
          capWidth: false,
          fillHeight: true,
          boundHeight: true,
          selfZoom: true,
        };
      }
      return {
        capWidth:
          surface.previewKind === "text" || surface.previewKind === "markdown",
        fillHeight: true,
      };
  }
}

/**
 * The card size, in cells, for a pane of `pane` screen pixels at `scale`.
 * Unless `fit.boundHeight` is set, it is never shorter than the card is on
 * the canvas, where its content was laid out to fit: a taller card scrolls in
 * its pane rather than clipping its last rows.
 */
export function focusCardCells(
  pane: { width: number; height: number },
  scale: number,
  canvasCard: { widthCells: number; heightCells: number },
  fit: FocusFit,
): { widthCells: number; heightCells: number } {
  let widthCells = Math.floor(pane.width / scale / CELL_SIZE);
  if (fit.capWidth) {
    widthCells = Math.min(
      widthCells,
      Math.max(canvasCard.widthCells, FORM_MAX_WIDTH_CELLS),
    );
  }
  const paneHeightCells = Math.floor(pane.height / scale / CELL_SIZE);
  let heightCells = canvasCard.heightCells;
  if (fit.boundHeight) {
    heightCells = paneHeightCells;
  } else if (fit.fillHeight) {
    heightCells = Math.max(heightCells, paneHeightCells);
  }
  return {
    widthCells: Math.max(MIN_FOCUS_WIDTH_CELLS, widthCells),
    heightCells: Math.max(MIN_FOCUS_HEIGHT_CELLS, heightCells),
  };
}
