import * as stylex from "@stylexjs/stylex";

import { breakpoints } from "@/lib/stylex/breakpoints.stylex";
import { layers } from "@/lib/stylex/layers.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

/**
 * The Project frame's regions (§3.4, §3.5): the project bar across the top,
 * the activity bar down the start edge (the tab bar along the bottom on
 * compact), the docked panel beside it and the canvas in what is left. Sizes come from the
 * unlayered `:root` variables in `globals.css`.
 */
export const layoutStyles = stylex.create({
  shell: {
    position: "relative",
    width: "100%",
    height: "100dvh",
    minWidth: 0,
    overflow: "hidden",
    // Keep native scrolling while preventing page pinch zoom over canvas controls.
    touchAction: "pan-x pan-y",
    backgroundColor: tokens.colorBg,
    color: tokens.colorText,
  },
  activityBar: {
    position: "absolute",
    zIndex: layers.frame,
    top: "var(--grafy-project-bar-height, 48px)",
    bottom: 0,
    insetInlineStart: 0,
    width: "var(--grafy-rail-width, 64px)",
    // Compact draws the tab bar along the bottom instead (`bottomBar`).
    display: { default: "block", [breakpoints.compact]: "none" },
  },
  /** The room banner's region: under the bar, across the canvas. */
  banner: {
    position: "absolute",
    zIndex: layers.frame,
    top: "calc(var(--grafy-project-bar-height, 48px) + env(safe-area-inset-top, 0px))",
    insetInlineStart:
      "calc(var(--grafy-rail-width, 0px) + var(--grafy-side-panel-width, 0px))",
    insetInlineEnd: 0,
    pointerEvents: "none",
  },
  /**
   * The canvas gives up only the activity bar's width. The panel slides over
   * it rather than pushing it, so opening one never reflows the canvas; a fit
   * keeps clear of the open panel instead (`fitObstacles`).
   */
  canvas: {
    position: "absolute",
    // The compact bar sits under the notch and grows by its inset (0 elsewhere).
    top: "calc(var(--grafy-project-bar-height, 48px) + env(safe-area-inset-top, 0px))",
    bottom: "var(--grafy-bottom-bar-height, 0px)",
    insetInlineStart: "var(--grafy-rail-width, 0px)",
    insetInlineEnd: 0,
    userSelect: "none",
    WebkitUserSelect: "none",
  },
  /**
   * While Review is open the canvas keeps its box, so its viewport and the
   * fit maths see an unchanged size (§8.2); it is only hidden and inert.
   *
   * `visibility: hidden` alone is not enough: a MapLibre attribution that has
   * been clicked carries `.maplibregl-compact-show`, whose own
   * `visibility: visible` from `maplibre-gl.css` wins over the inherited
   * hidden, and its controls sit at `z-index: 2`. So the canvas is also made
   * transparent, takes no pointer, and is stacked below the review frame while
   * being cut off from it by `isolation`, which keeps the attribution's
   * `z-index` from reaching out of the canvas and painting over the pane.
   */
  canvasHidden: {
    visibility: "hidden",
    opacity: 0,
    pointerEvents: "none",
    isolation: "isolate",
    zIndex: 0,
  },
  /**
   * Review takes the canvas's region beside the activity bar and the panel.
   * On a phone it takes the whole screen, its own top bar over the project
   * bar's, and the tab bar hides (§3.6).
   *
   * It sits one above the hidden canvas rather than at `auto`, because a
   * MapLibre control inside that canvas is at `z-index: 2`, and its own
   * stacking context (`isolation` here, and the one on `canvasHidden`) is what
   * keeps the two orders from meeting in the middle.
   */
  review: {
    position: "absolute",
    zIndex: { default: 1, [breakpoints.compact]: layers.frame },
    isolation: "isolate",
    top: {
      default:
        "calc(var(--grafy-project-bar-height, 48px) + env(safe-area-inset-top, 0px))",
      [breakpoints.compact]: 0,
    },
    paddingTop: {
      default: 0,
      [breakpoints.compact]: "env(safe-area-inset-top, 0px)",
    },
    bottom: 0,
    insetInlineStart: {
      default:
        "calc(var(--grafy-rail-width, 0px) + var(--grafy-side-panel-width, 0px))",
      [breakpoints.compact]: 0,
    },
    insetInlineEnd: 0,
    boxSizing: "border-box",
    transitionProperty: "inset-inline-start",
    transitionDuration: "var(--grafy-side-panel-duration, 0ms)",
    transitionTimingFunction: "var(--grafy-side-panel-ease, ease)",
    backgroundColor: tokens.colorBg,
  },
  reviewInUse: {
    position: "relative",
    isolation: "isolate",
    flexGrow: 1,
    minHeight: 0,
    minWidth: 0,
    overflow: "hidden",
    backgroundColor: tokens.colorBg,
  },
  /* The skeleton frame shown while the Workbench loads. */
  skeletonBar: {
    position: "absolute",
    top: 0,
    insetInline: 0,
    height: "var(--grafy-project-bar-height, 48px)",
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
    backgroundColor: tokens.colorSurface,
  },
  skeletonActivity: {
    backgroundColor: tokens.colorSurface,
    borderInlineEndWidth: 1,
    borderInlineEndStyle: "solid",
    borderInlineEndColor: tokens.colorDivider,
    height: "100%",
  },
  skeletonCanvas: {
    display: "grid",
    placeItems: "center",
  },
  skeletonPlates: {
    display: "flex",
    gap: tokens.space4,
  },
  skeletonPlate: {
    width: "160px",
    height: "96px",
    borderRadius: tokens.radiusLg,
    backgroundColor: tokens.colorSurfaceMuted,
    opacity: 0.7,
  },
  visuallyHidden: {
    position: "absolute",
    width: "1px",
    height: "1px",
    padding: 0,
    margin: "-1px",
    overflow: "hidden",
    borderWidth: 0,
    clip: "rect(0, 0, 0, 0)",
    whiteSpace: "nowrap",
  },
});
