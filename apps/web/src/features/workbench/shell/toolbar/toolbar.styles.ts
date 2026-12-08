import * as stylex from "@stylexjs/stylex";

import { tokens } from "@/lib/stylex/tokens.stylex";

/** The canvas dock (`CanvasDock`). */
export const toolbarStyles = stylex.create({
  /*
   * Canvas tools dock over the canvas; the left edge belongs to app navigation.
   * The compact frame does not draw the dock (the ＋ tab's Add sheet replaces
   * it); the phone rules below cover a medium or wide window that is short.
   */
  toolDock: {
    position: "absolute",
    zIndex: 20,
    bottom: {
      default: "18px",
      "@media (max-width: 720px) and (min-height: 501px)":
        "max(12px, env(safe-area-inset-bottom))",
      "@media (max-height: 500px)": "max(8px, env(safe-area-inset-bottom))",
    },
    // Centred on the canvas the docked side panel leaves showing (the panel
    // slides over the canvas's start edge, `--grafy-side-panel-width` wide),
    // unless that is too narrow for the centred dock to clear the zoom pill
    // (195px from the right edge, plus a gap and half the widest dock,
    // ~165px): then it slides left just enough. It moves on the panel's clock.
    left: {
      default:
        "min(calc(50% + var(--grafy-side-panel-width, 0px) / 2), calc(100% - 368px))",
      "@media (max-width: 720px)":
        "calc(12px + env(safe-area-inset-left, 0px))",
      "@media (max-height: 500px)":
        "calc(12px + env(safe-area-inset-left, 0px))",
    },
    right: "auto",
    transitionProperty: "left",
    transitionDuration: "var(--grafy-side-panel-duration, 0ms)",
    transitionTimingFunction: "var(--grafy-side-panel-ease, ease)",
    maxWidth: {
      default: "none",
      "@media (max-width: 720px) and (min-height: 501px)":
        "calc(100% - 24px - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px))",
      "@media (max-height: 500px)":
        "calc(100% - 248px - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px))",
    },
    display: "flex",
    alignItems: "center",
    gap: {
      default: "4px",
      "@media (max-width: 720px)": "0px",
      "@media (max-height: 500px)": "0px",
    },
    paddingBlock: "5px",
    paddingInline: {
      default: "6px",
      "@media (max-width: 720px)": "4px",
      "@media (max-height: 500px)": "4px",
    },
    overflowX: {
      default: "visible",
      "@media (max-width: 720px)": "auto",
      "@media (max-height: 500px)": "auto",
    },
    overscrollBehaviorX: "contain",
    scrollbarWidth: "none",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: "light-dark(rgba(15, 23, 42, 0.1), rgba(255, 255, 255, 0.15))",
    borderRadius: tokens.radiusLg,
    backgroundColor:
      "light-dark(rgba(255, 255, 255, 0.94), rgba(30, 35, 44, 0.92))",
    backdropFilter: "blur(12px)",
    WebkitBackdropFilter: "blur(12px)",
    boxShadow: tokens.shadowNodeRaised,
    transform: {
      default: "translateX(-50%)",
      "@media (max-width: 720px)": "none",
      "@media (max-height: 500px)": "none",
    },
  },
  /*
   * The dock's own 44px family: `phoneTouch.rail` (720px) plus a phone held
   * sideways, which is wider than 720px but has no more room for a fingertip.
   * Replaces `phoneTouch.rail` on dock buttons; never compose the two.
   */
  dockTouch: {
    minWidth: {
      default: "unset",
      "@media (max-width: 720px)": "44px",
      "@media (max-height: 500px)": "44px",
    },
    minHeight: {
      default: "unset",
      "@media (max-width: 720px)": "44px",
      "@media (max-height: 500px)": "44px",
    },
  },
  dockButton: {
    color: {
      default: tokens.colorText,
      ":hover:not(:disabled)": tokens.colorTextEmphasis,
      ":disabled": "light-dark(#9CA3AF, #687385)",
    },
  },
  dockDangerButton: {
    color: {
      default: tokens.colorText,
      ":hover:not(:disabled)": tokens.colorDanger,
      ":disabled": "light-dark(#9CA3AF, #687385)",
    },
  },
  dockButtonActive: {
    backgroundColor: {
      default: tokens.colorAccentSoft,
      ":hover:not(:disabled)": tokens.colorAccentSoft,
    },
    color: {
      default: tokens.colorTextEmphasis,
      ":hover:not(:disabled)": tokens.colorTextEmphasis,
    },
  },
  /* Kept in the DOM so each icon button still has an accessible name. */
  railDivider: {
    width: "1px",
    height: {
      default: "18px",
      "@media (max-width: 720px)": "24px",
    },
    flexShrink: 0,
    marginInline: {
      default: "4px",
      "@media (max-width: 720px)": "0px",
      "@media (max-height: 500px)": "0px",
    },
    backgroundColor: tokens.colorDivider,
  },
  shapesMenuWrap: {
    position: "relative",
    display: "flex",
  },
  selectionLabel: {
    display: "inline-flex",
    alignItems: "center",
    height: "24px",
    paddingInline: "9px",
    borderRadius: "9999px",
    backgroundColor: tokens.colorAccentSoft,
    color: tokens.colorTextEmphasis,
    fontSize: tokens.fontSizeXs,
    fontWeight: 600,
    fontVariantNumeric: "tabular-nums",
    lineHeight: 1,
    whiteSpace: "nowrap",
  },
  /* A disabled button takes no pointer events; its wrapper shows why. */
  disabledWrap: {
    display: "inline-flex",
    borderRadius: tokens.radiusMd,
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
  },
  disabledInTooltip: {
    pointerEvents: "none",
  },
});
