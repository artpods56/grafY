/**
 * Fitting a graph into the part of the canvas that floating chrome leaves.
 *
 * On a phone the header, the Graph switcher, the tool dock, and the zoom
 * controls float over the canvas and together cover a third of it, so a fit
 * that centres the graph in the whole canvas puts cards under them. An
 * axis-aligned box that avoids an obstacle box lies wholly above, below, left
 * of, or right of it, so trying each side for each obstacle finds the largest
 * fit exactly. A handful of obstacles keeps that search tiny.
 *
 * Pure: no React, no DOM.
 */

export interface ScreenBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface FitFrame {
  zoom: number;
  /** Where the graph's centre lands, relative to the container's top-left. */
  screenX: number;
  screenY: number;
}

/** More than this many obstacles and the search is skipped (4^n frames). */
const MAX_OBSTACLES = 6;
/** The gutter never grows past this, however loose the padding ratio. */
const MAX_GUTTER = 24;

/**
 * Obstacles in container coordinates, clipped to the container; any that miss
 * it, or are empty once clipped, are dropped.
 */
export function clipObstacles(
  container: { width: number; height: number },
  obstacles: readonly ScreenBox[],
): ScreenBox[] {
  const clipped: ScreenBox[] = [];
  for (const box of obstacles) {
    const left = Math.max(box.left, 0);
    const top = Math.max(box.top, 0);
    const right = Math.min(box.right, container.width);
    const bottom = Math.min(box.bottom, container.height);
    if (right - left < 1 || bottom - top < 1) continue;
    clipped.push({ left, top, right, bottom });
  }
  return clipped;
}

/**
 * The largest fit of `bounds` (world units) into `container` that keeps clear
 * of every obstacle, or `null` when none leaves room or there are too many to
 * search. Inside its region the graph slides as near the canvas centre as the
 * region allows, and between equal zooms (a sparse graph at the zoom cap) the
 * frame nearest the centre wins, so the graph stays where the eye expects it.
 */
export function fitAroundObstacles(
  container: { width: number; height: number },
  obstacles: readonly ScreenBox[],
  bounds: { width: number; height: number },
  paddingRatio: number,
  maxZoom: number,
): FitFrame | null {
  const boxes = clipObstacles(container, obstacles);
  if (boxes.length > MAX_OBSTACLES) return null;
  const boundsWidth = Math.max(bounds.width, 1);
  const boundsHeight = Math.max(bounds.height, 1);
  const ratio = Math.min(Math.max(paddingRatio, 0), 0.9);

  const centreX = container.width / 2;
  const centreY = container.height / 2;
  let best: { frame: FitFrame; distance: number } | null = null;
  const choices = 4 ** boxes.length;
  for (let choice = 0; choice < choices; choice += 1) {
    let left = 0;
    let top = 0;
    let right = container.width;
    let bottom = container.height;
    let rest = choice;
    for (const box of boxes) {
      const side = rest % 4;
      rest = Math.floor(rest / 4);
      if (side === 0) bottom = Math.min(bottom, box.top);
      else if (side === 1) top = Math.max(top, box.bottom);
      else if (side === 2) right = Math.min(right, box.left);
      else left = Math.max(left, box.right);
    }
    const width = right - left;
    const height = bottom - top;
    const gutter = Math.min((ratio * Math.min(width, height)) / 2, MAX_GUTTER);
    const innerWidth = width - 2 * gutter;
    const innerHeight = height - 2 * gutter;
    if (innerWidth <= 0 || innerHeight <= 0) continue;
    const zoom = Math.min(
      innerWidth / boundsWidth,
      innerHeight / boundsHeight,
      maxZoom,
    );
    const halfWidth = (boundsWidth * zoom) / 2 + gutter;
    const halfHeight = (boundsHeight * zoom) / 2 + gutter;
    const screenX = clamp(centreX, left + halfWidth, right - halfWidth);
    const screenY = clamp(centreY, top + halfHeight, bottom - halfHeight);
    const distance = Math.hypot(screenX - centreX, screenY - centreY);
    if (
      best !== null &&
      (zoom < best.frame.zoom ||
        (zoom === best.frame.zoom && distance >= best.distance))
    ) {
      continue;
    }
    best = { frame: { zoom, screenX, screenY }, distance };
  }
  return best?.frame ?? null;
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), high);
}
