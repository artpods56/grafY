/**
 * What the canvas quiets as the camera pulls back: card interiors stop taking
 * the pointer, and small type fades before it can alias. Nothing here swaps a
 * component or changes a card's geometry.
 */

/** Below this zoom a card's rows cannot be read, so its interior is a picture. */
export const PASSIVE_INTERIOR_ZOOM = 0.5;
export const PASSIVE_INTERIOR_RESTORE_ZOOM = 0.54;

export function nextPassiveInterior(passive: boolean, zoom: number): boolean {
  return (
    zoom < (passive ? PASSIVE_INTERIOR_RESTORE_ZOOM : PASSIVE_INTERIOR_ZOOM)
  );
}

/** 0 at `from` and below, 1 at `to` and above, in steps of a hundredth. */
function ramp(zoom: number, from: number, to: number): number {
  const share = Math.min(Math.max((zoom - from) / (to - from), 0), 1);
  return Math.round(share * 100) / 100;
}

/**
 * The custom properties a canvas layer sets beside its transform. Every reader
 * defaults to 1, so the Stage and other surfaces are untouched.
 */
export function zoomOpticsStyle(zoom: number) {
  return {
    // 8.5px to 11px type: starts softening at 70% and clears by 35%.
    "--cell-micro-text-opacity": ramp(zoom, 0.35, 0.7),
    // A card's 12px title stays slightly longer as a landmark.
    "--cell-title-opacity": ramp(zoom, 0.22, 0.45),
    // A 20px headline figure holds down to 25% and clears before 15%.
    "--cell-headline-opacity": ramp(zoom, 0.17, 0.25),
    // 1px card edges, specular highlights and grid rules: dissolve before they
    // beat against the pixel grid below half zoom.
    "--cell-hairline-opacity": ramp(zoom, 0.3, 0.6),
  };
}
