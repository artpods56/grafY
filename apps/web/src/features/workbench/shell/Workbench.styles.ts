import * as stylex from "@stylexjs/stylex";

import { tokens } from "@/lib/stylex/tokens.stylex";

export const workbenchStyles = stylex.create({
  canvasLabDock: {
    position: "absolute",
    zIndex: 40,
    top: "calc(var(--grafy-project-bar-height, 48px) + 16px)",
    left: "calc(var(--grafy-rail-width, 0px) + var(--grafy-side-panel-width, 0px) + 16px)",
    width: {
      default: "244px",
      "@media (max-width: 620px)": "min(244px, calc(100% - 48px))",
    },
    maxHeight: "calc(100% - 110px - env(safe-area-inset-bottom, 0px))",
    padding: "12px",
    backgroundColor: tokens.colorBg,
  },
  emptyCanvas: {
    position: "absolute",
    // The open docked panel covers the canvas's start edge: centre in the rest.
    inset: 0,
    insetInlineStart: "var(--grafy-side-panel-width, 0px)",
    display: "grid",
    placeItems: "center",
    pointerEvents: "none",
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeSm,
    zIndex: 1,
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
