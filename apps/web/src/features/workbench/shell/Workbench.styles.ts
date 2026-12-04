import * as stylex from "@stylexjs/stylex";

import { tokens } from "@/lib/stylex/tokens.stylex";

export const workbenchStyles = stylex.create({
  canvasLabDock: {
    position: "absolute",
    zIndex: 40,
    top: "calc(70px + env(safe-area-inset-top, 0px))",
    left: "calc(16px + env(safe-area-inset-left, 0px))",
    width: {
      default: "244px",
      "@media (max-width: 620px)": "min(244px, calc(100% - 48px))",
    },
    maxHeight: "calc(100% - 110px - env(safe-area-inset-bottom, 0px))",
    padding: "12px",
    backgroundColor: tokens.colorBg,
  },
  /*
   * Sits beside the two docked sidebar panes — the workspace rail and the workbench
   * side panel — and gives up exactly their width, so the canvas is never covered.
   * Floating chrome anchors to this box.
   */
  shell: {
    position: "relative",
    marginInlineStart:
      "calc(var(--grafy-rail-width, 0px) + var(--grafy-side-panel-width, 0px))",
    width:
      "calc(100% - var(--grafy-rail-width, 0px) - var(--grafy-side-panel-width, 0px))",
    // The canvas edge moves with the side panel's edge, on the same clock.
    transitionProperty: "margin-inline-start, width",
    transitionDuration: "var(--grafy-side-panel-duration, 0ms)",
    transitionTimingFunction: "var(--grafy-side-panel-ease, ease)",
    minWidth: 0,
    height: "100svh",
    overflow: "hidden",
    // Keep native scrolling while preventing page pinch zoom over canvas controls.
    touchAction: "pan-x pan-y",
    backgroundColor: tokens.colorBg,
    color: tokens.colorText,
  },
  emptyCanvas: {
    position: "absolute",
    inset: 0,
    display: "grid",
    placeItems: "center",
    pointerEvents: "none",
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeSm,
    zIndex: 1,
  },
  canvas: {
    position: "absolute",
    inset: 0,
    userSelect: "none",
    WebkitUserSelect: "none",
  },
  /** The canvas starts under the project bar (and, at 620px, the rail's phone header). */
  canvasBelowBar: {
    top: {
      default: "var(--grafy-project-bar-height, 48px)",
      "@media (max-width: 620px)":
        "calc(var(--grafy-mobile-header-height, 56px) + env(safe-area-inset-top, 0px) + var(--grafy-project-bar-height, 48px))",
    },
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
  spinner: {
    animationName: "grafy-spin",
    animationDuration: "900ms",
    animationIterationCount: "infinite",
    animationTimingFunction: "linear",
  },
});
