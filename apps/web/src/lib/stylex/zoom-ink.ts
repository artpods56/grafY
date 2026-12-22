import * as stylex from "@stylexjs/stylex";

/**
 * Type that fades as the canvas zooms out. The canvas sets the properties
 * (`cell-canvas/zoom-lod.ts`); everywhere else they are unset and the type is
 * solid.
 */
export const zoomInk = stylex.create({
  micro: { opacity: "var(--cell-micro-text-opacity, 1)" },
  title: { opacity: "var(--cell-title-opacity, 1)" },
  headline: { opacity: "var(--cell-headline-opacity, 1)" },
  // A small mark beside a title stays faintly, so a card keeps its face.
  mark: { opacity: "max(0.55, var(--cell-title-opacity, 1))" },
});
