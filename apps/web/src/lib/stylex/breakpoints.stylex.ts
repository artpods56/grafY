import * as stylex from "@stylexjs/stylex";

/**
 * The shell's layout tiers as StyleX media-query constants, for use as
 * condition keys: `{ default: "48px", [breakpoints.compact]: "52px" }`.
 *
 * Each tier reuses a family the app already had (no new boundary):
 * - `compact`: the workbench's phone frame, 720px wide or 500px tall (a phone
 *   on its side). `phoneTouch.rail` holds the width half of it.
 * - `medium`: 721–860px, where the activity bar narrows and panels overlay.
 * - `wide`: from 861px, where panels dock.
 * - `roomy`: from 1280px, the larger panel default.
 * - `coarse`: a touch pointer at any width (tablets), the 44px target family.
 *
 * `src/lib/breakpoints.ts` holds the same queries, without `@media`, for
 * `useMediaQuery`; `breakpoints.test.ts` pins the two to each other.
 */
export const breakpoints = stylex.defineConsts({
  compact: "@media (max-width: 720px), (max-height: 500px)",
  medium: "@media (min-width: 721px) and (max-width: 860px)",
  wide: "@media (min-width: 861px)",
  roomy: "@media (min-width: 1280px)",
  coarse: "@media (pointer: coarse)",
});
