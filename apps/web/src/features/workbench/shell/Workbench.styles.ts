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
  /*
   * Canvas tools dock over the canvas; the left edge belongs to app navigation.
   * On a phone the dock hugs the bottom-left corner at its content width, so the
   * rest of the bottom edge stays canvas: upright, the zoom column stands above
   * it on the right; sideways, the zoom pill shares its row, which is why the
   * short layout caps the dock's width at what that pill leaves
   * (CanvasZoomControls.tsx keeps the matching geometry).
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
    // Centred, unless the canvas is too narrow for the centred dock to clear
    // the zoom pill (195px from the right edge, plus a gap and half the widest
    // dock, ~165px): then it slides left just enough. A docked side panel can
    // narrow a desktop canvas to that width.
    left: {
      default: "min(50%, calc(100% - 368px))",
      "@media (max-width: 720px)":
        "calc(12px + env(safe-area-inset-left, 0px))",
      "@media (max-height: 500px)":
        "calc(12px + env(safe-area-inset-left, 0px))",
    },
    right: "auto",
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
  /*
   * Duplicate and Delete act on a selection. On a phone they leave the dock while
   * there is nothing to act on, so the dock fits without scrolling; selecting a
   * card brings them back.
   */
  dockSelectionAction: {
    display: {
      default: "inline-flex",
      "@media (max-width: 720px)": {
        default: "inline-flex",
        ":disabled": "none",
      },
      "@media (max-height: 500px)": {
        default: "inline-flex",
        ":disabled": "none",
      },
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
  railMenuButton: {
    width: "100%",
    justifyContent: "flex-start",
    gap: "8px",
    paddingInline: "9px",
    fontSize: tokens.fontSizeSm,
    fontWeight: 650,
    textAlign: "left",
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
  shapesMenu: {
    // Leaves the phone dock, which scrolls and would clip it.
    position: {
      default: "absolute",
      "@media (max-width: 720px)": "fixed",
      "@media (max-height: 500px)": "fixed",
    },
    left: {
      default: 0,
      "@media (max-width: 720px)":
        "calc(var(--grafy-rail-width, 0px) + 12px + env(safe-area-inset-left, 0px))",
      "@media (max-height: 500px)":
        "calc(var(--grafy-rail-width, 0px) + 12px + env(safe-area-inset-left, 0px))",
    },
    bottom: {
      default: "calc(100% + 8px)",
      "@media (max-width: 720px) and (min-height: 501px)":
        "calc(80px + env(safe-area-inset-bottom))",
      "@media (max-height: 500px)": "calc(72px + env(safe-area-inset-bottom))",
    },
    zIndex: 45,
    display: "grid",
    gap: "3px",
    minWidth: "132px",
    padding: "6px",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: "light-dark(rgba(15, 23, 42, 0.1), rgba(255, 255, 255, 0.15))",
    borderRadius: tokens.radiusLg,
    backgroundColor:
      "light-dark(rgba(255, 255, 255, 0.94), rgba(30, 35, 44, 0.92))",
    backdropFilter: "blur(12px)",
    WebkitBackdropFilter: "blur(12px)",
    boxShadow: tokens.shadowNodeRaised,
  },
  selectionToolbar: {
    zIndex: 25,
    minHeight: "42px",
    maxWidth: {
      default: "none",
      "@media (max-width: 720px)":
        "calc(100vw - 24px - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px))",
    },
    display: "flex",
    alignItems: "center",
    gap: "4px",
    paddingBlock: "5px",
    paddingInline: "6px",
    overflowX: {
      default: "visible",
      "@media (max-width: 720px)": "auto",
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
    pointerEvents: "auto",
  },
  cellSelectionToolbar: {
    position: "absolute",
    // On a phone, below the Graph switcher (its 44px targets make a 52px bar,
    // plus an 8px gap), and below the app header where there is one (the
    // shell's 620px); a wider phone has no header to clear.
    top: {
      default: "14px",
      "@media (max-width: 720px)": "74px",
      "@media (max-width: 620px)":
        "calc(var(--grafy-mobile-overlay-top, 68px) + env(safe-area-inset-top) + 60px)",
    },
    left: "50%",
    transform: "translateX(-50%)",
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
  selectionDivider: {
    width: "1px",
    height: "18px",
    flexShrink: 0,
    marginInline: "2px",
    backgroundColor: tokens.colorDivider,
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
