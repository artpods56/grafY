/**
 * The shell's layout tiers as media queries for `useMediaQuery`. StyleX styles
 * use `breakpoints` from `@/lib/stylex/breakpoints.stylex` instead; the two hold
 * the same queries, pinned by `breakpoints.test.ts`, so a JavaScript decision
 * and the CSS it pairs with switch at the same width.
 */
export const COMPACT_QUERY = "(max-width: 720px), (max-height: 500px)";
export const MEDIUM_QUERY = "(min-width: 721px) and (max-width: 860px)";
export const WIDE_QUERY = "(min-width: 861px)";
export const ROOMY_QUERY = "(min-width: 1280px)";
export const COARSE_POINTER_QUERY = "(pointer: coarse)";

export const mediaQueries = {
  compact: COMPACT_QUERY,
  medium: MEDIUM_QUERY,
  wide: WIDE_QUERY,
  roomy: ROOMY_QUERY,
  coarse: COARSE_POINTER_QUERY,
} as const;
