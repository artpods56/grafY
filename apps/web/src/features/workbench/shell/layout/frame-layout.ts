/**
 * The Project frame's geometry rules (§3.1, §3.2), pure so they are tested
 * without a browser. The CSS that pairs with them reads the same numbers from
 * `globals.css` (`--grafy-rail-width`) and `breakpoints.stylex.ts`.
 */

/** compact: phone (≤ 720 wide or ≤ 500 tall); medium: 721–860; wide: 861 and up. */
export type FrameTier = "compact" | "medium" | "wide";

/** How the panel shows: beside the canvas, or over its edge. */
export type PanelPresentation = "docked" | "overlay";

export const ACTIVITY_BAR_WIDTH = 64;
export const PANEL_MIN_WIDTH = 240;
export const PANEL_MAX_WIDTH = 420;
/** The narrowest canvas a docked panel may leave (861–1023). */
export const CANVAS_MIN_WIDTH = 480;
/** The medium overlay's width. */
export const PANEL_OVERLAY_WIDTH = 320;
const ROOMY_MIN_WIDTH = 1280;
const COMPACT_MAX_WIDTH = 720;
const COMPACT_MAX_HEIGHT = 500;
const MEDIUM_MAX_WIDTH = 860;

export function frameTier(width: number, height: number): FrameTier {
  if (width <= COMPACT_MAX_WIDTH || height <= COMPACT_MAX_HEIGHT) {
    return "compact";
  }
  return width <= MEDIUM_MAX_WIDTH ? "medium" : "wide";
}

/** Wide docks; medium and (until slice 07's sheets) compact overlay. */
export function panelPresentation(tier: FrameTier): PanelPresentation {
  return tier === "wide" ? "docked" : "overlay";
}

/** With no stored width: 320 below 1280 and 360 at or above. */
export function defaultPanelWidth(viewportWidth: number): number {
  return viewportWidth >= ROOMY_MIN_WIDTH ? 360 : 320;
}

/** A width inside 240–420. */
export function clampPanelWidth(width: number): number {
  return Math.min(PANEL_MAX_WIDTH, Math.max(PANEL_MIN_WIDTH, width));
}

/**
 * The docked panel's width at `viewportWidth`: the stored width (or the tier
 * default), clamped to 240–420 and then narrowed so the canvas keeps at least
 * 480 beside the 64px activity bar. It never goes below 240.
 */
export function dockedPanelWidth(
  stored: number | null,
  viewportWidth: number,
): number {
  const wanted =
    stored !== null && Number.isFinite(stored) && stored > 0
      ? stored
      : defaultPanelWidth(viewportWidth);
  const room = viewportWidth - ACTIVITY_BAR_WIDTH - CANVAS_MIN_WIDTH;
  return Math.round(
    Math.max(PANEL_MIN_WIDTH, Math.min(clampPanelWidth(wanted), room)),
  );
}

/**
 * How much of the canvas's left edge a panel covers, which a fit keeps clear
 * of. A docked panel shrinks the canvas instead, so it covers nothing.
 */
export function fitLeftClearance({
  presentation,
  open,
  width,
}: {
  presentation: PanelPresentation;
  open: boolean;
  width: number;
}): number {
  return open && presentation === "overlay" ? width : 0;
}

/**
 * Whether a change of the canvas's width moves the view to keep its centre
 * (§10.7). Not while Review is open (§8.2): the canvas is hidden underneath
 * and keeps its viewport `{x, y, zoom}` as it was, so closing Review lands on
 * the same view whatever the window did meanwhile.
 */
export function keepsCanvasCentre({
  reviewOpen,
}: {
  reviewOpen: boolean;
}): boolean {
  return !reviewOpen;
}
