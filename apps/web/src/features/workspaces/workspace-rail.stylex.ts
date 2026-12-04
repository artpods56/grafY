import * as stylex from "@stylexjs/stylex";

import { tokens } from "@/lib/stylex/tokens.stylex";

/**
 * The Workspace frame's styles (W1): the slim rail on `colorSurface` with a
 * hairline `colorDivider` edge, and the frame it sits in. Widths come from
 * `--grafy-rail-width` in `globals.css` (220 or 64 collapsed; 64 forced at
 * 721–860; 0 on compact, ≤ 720 wide or ≤ 500 tall, where the app header takes
 * over), the single width
 * contract shared with the page layouts.
 */

/**
 * Applied to a graph row (in `WorkspaceGraphPanel`) so the row's menu trigger
 * can reveal on row hover / focus.
 */
export const graphRowMarker = stylex.defaultMarker();

// `breakpoints.medium` and `.compact`, spelled out: StyleX takes an imported
// constant as a property's condition, not as a whole-style at-rule key, which
// the rows below use. `breakpoints.test.ts` pins the queries themselves.
const MEDIUM = "@media (min-width: 721px) and (max-width: 860px)";
const COMPACT = "@media (max-width: 720px), (max-height: 500px)";

export const railStyles = stylex.create({
  frame: {
    minHeight: "100svh",
    backgroundColor: tokens.colorBg,
    color: tokens.colorText,
  },
  frameMain: {
    minHeight: "100svh",
  },

  rail: {
    position: "fixed",
    zIndex: 50,
    inset: "0 auto 0 0",
    width: "var(--grafy-rail-width)",
    display: { default: "flex", [COMPACT]: "none" },
    flexDirection: "column",
    gap: "4px",
    padding: "12px 12px 12px calc(12px + env(safe-area-inset-left, 0px))",
    overflowX: "hidden",
    overflowY: "auto",
    borderRightWidth: "1px",
    borderRightStyle: "solid",
    borderRightColor: tokens.colorDivider,
    backgroundColor: tokens.colorSurface,
    color: tokens.colorText,
    transition: "width 180ms ease",
    "@media (prefers-reduced-motion: reduce)": {
      transition: "none",
    },
  },
  /** Collapsed (64): rows centre their icon. Applied by state, and forced at 721–860. */
  railCompact: {
    paddingInline: "8px",
  },
  railMedium: {
    [MEDIUM]: {
      paddingInline: "8px",
    },
  },
  /** Dragging the resize handle moves the width on the pointer's clock. */
  railNoTransition: {
    transition: "none",
  },
  /** A row's label: hidden while collapsed and at the forced-64 tier. */
  copy: {
    flex: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    display: { default: "inline", [MEDIUM]: "none" },
  },
  copyHidden: {
    display: "none",
  },

  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "4px",
    minHeight: "36px",
    marginBottom: "4px",
    flexShrink: 0,
  },
  headerCollapsed: {
    flexDirection: "column",
    justifyContent: "center",
  },
  brand: {
    display: "inline-flex",
    alignItems: "center",
    minWidth: 0,
    height: "36px",
    paddingInline: "8px",
    borderWidth: 0,
    borderStyle: "none",
    borderRadius: tokens.radiusSm,
    backgroundColor: {
      default: "transparent",
      ":hover": tokens.colorHover,
    },
    color: tokens.colorTextEmphasis,
    cursor: "pointer",
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
  },
  wordmark: {
    display: { default: "block", [MEDIUM]: "none" },
    height: "22px",
    width: "auto",
  },
  wordmarkHidden: {
    display: "none",
  },
  brandIcon: {
    display: { default: "none", [MEDIUM]: "block" },
    width: "24px",
    height: "24px",
  },
  brandIconShown: {
    display: "block",
  },
  collapseToggle: {
    display: { default: "inline-grid", "@media (max-width: 860px)": "none" },
    placeItems: "center",
    flexShrink: 0,
    width: "28px",
    height: "28px",
    padding: 0,
    borderWidth: 0,
    borderStyle: "none",
    borderRadius: tokens.radiusSm,
    backgroundColor: {
      default: "transparent",
      ":hover": tokens.colorHover,
    },
    color: {
      default: tokens.colorSubtle,
      ":hover": tokens.colorTextEmphasis,
    },
    cursor: "pointer",
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
  },

  resize: {
    position: "absolute",
    top: 0,
    right: "-3px",
    bottom: 0,
    zIndex: 2,
    width: "6px",
    cursor: "col-resize",
    touchAction: "none",
    "@media (max-width: 860px)": {
      display: "none",
    },
    "::after": {
      content: '""',
      position: "absolute",
      top: 0,
      bottom: 0,
      left: "2px",
      width: "1px",
      backgroundColor: "transparent",
      transition: "background-color 140ms ease",
    },
    ":hover::after": {
      backgroundColor: tokens.colorBorderStrong,
    },
  },
  resizeActive: {
    "::after": {
      backgroundColor: tokens.colorAccent,
    },
  },

  nav: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: "2px",
    minWidth: 0,
    marginTop: "8px",
  },
  spacer: {
    flex: 1,
  },
  item: {
    position: "relative",
    width: "100%",
    minWidth: 0,
    minHeight: "34px",
    display: "flex",
    alignItems: "center",
    gap: "10px",
    paddingBlock: "6px",
    paddingInline: "11px",
    overflow: "hidden",
    borderWidth: 0,
    borderStyle: "none",
    borderRadius: tokens.radiusSm,
    backgroundColor: {
      default: "transparent",
      ":hover:not(:disabled)": tokens.colorHover,
    },
    color: {
      default: tokens.colorMuted,
      ":hover:not(:disabled)": tokens.colorTextEmphasis,
      ":disabled": tokens.colorTextDisabled,
    },
    cursor: { default: "pointer", ":disabled": "default" },
    fontFamily: "inherit",
    fontSize: tokens.fontSizeMd,
    fontWeight: 450,
    textAlign: "start",
    textDecoration: "none",
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
    outlineOffset: "-2px",
    [MEDIUM]: {
      justifyContent: "center",
      paddingInline: 0,
    },
  },
  itemCollapsed: {
    justifyContent: "center",
    paddingInline: 0,
  },
  /** The current destination: accent-soft fill and a 2px inset bar. */
  itemActive: {
    backgroundColor: {
      default: tokens.colorAccentSoft,
      ":hover:not(:disabled)": tokens.colorAccentSoft,
    },
    color: {
      default: tokens.colorTextEmphasis,
      ":hover:not(:disabled)": tokens.colorTextEmphasis,
    },
    fontWeight: 550,
    boxShadow: `inset 2px 0 0 ${tokens.colorAccent}`,
  },
  icon: {
    flexShrink: 0,
    width: "16px",
    height: "16px",
  },
  badge: {
    minWidth: "18px",
    marginInlineStart: "auto",
    paddingBlock: "1px",
    paddingInline: "6px",
    borderRadius: "9999px",
    backgroundColor: tokens.colorAccent,
    color: tokens.colorOnAccent,
    fontSize: "10px",
    fontWeight: 600,
    lineHeight: "16px",
    textAlign: "center",
    fontVariantNumeric: "tabular-nums",
  },
  /** On the icon's corner while the labels are hidden. */
  badgeDot: {
    position: "absolute",
    top: "4px",
    right: "8px",
    minWidth: "16px",
    paddingInline: "4px",
    lineHeight: "14px",
  },

  footer: {
    marginTop: "4px",
    paddingTop: "8px",
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: tokens.colorDivider,
  },
  account: {
    width: "100%",
    display: "flex",
    alignItems: "center",
    gap: "10px",
    padding: "6px",
    overflow: "hidden",
    borderWidth: 0,
    borderStyle: "none",
    borderRadius: tokens.radiusMd,
    backgroundColor: {
      default: "transparent",
      ":hover": tokens.colorHover,
      ":is([data-popup-open])": tokens.colorHover,
    },
    color: tokens.colorText,
    cursor: "pointer",
    fontFamily: "inherit",
    textAlign: "start",
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
    [MEDIUM]: {
      justifyContent: "center",
    },
  },
  avatar: {
    flex: "0 0 28px",
    width: "28px",
    height: "28px",
    display: "grid",
    placeItems: "center",
    borderRadius: "9999px",
    backgroundColor: tokens.colorAccentSoft,
    color: tokens.colorTextEmphasis,
    fontSize: tokens.fontSizeXs,
    fontWeight: 600,
    letterSpacing: "0.02em",
  },
  accountCopy: {
    flex: 1,
    minWidth: 0,
    display: { default: "grid", [MEDIUM]: "none" },
    gap: "1px",
  },
  accountName: {
    overflow: "hidden",
    color: tokens.colorTextEmphasis,
    fontSize: tokens.fontSizeMd,
    fontWeight: 500,
    lineHeight: 1.3,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  accountEmail: {
    overflow: "hidden",
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
    lineHeight: 1.3,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },

  /** Row menus (`GraphRowMenu`) share the frame's popover chrome. */
  accountPositioner: {
    zIndex: {
      default: 80,
      // Portaled to the document, so on a phone it has to clear the open rail.
      "@media (max-width: 620px)": 89,
    },
  },
  accountMenu: {
    minWidth: "212px",
    padding: "6px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    borderRadius: tokens.radiusLg,
    backgroundColor: tokens.colorSurface,
    color: tokens.colorText,
    boxShadow: tokens.shadowNodeRaised,
  },
  accountThemeBlock: {
    display: "grid",
    gap: "6px",
    padding: "4px 4px 6px",
  },
  accountThemeLabel: {
    paddingInline: "4px",
    color: tokens.colorSubtle,
    fontSize: "10px",
    fontWeight: 600,
    letterSpacing: "0.08em",
    textTransform: "uppercase",
  },
  accountMenuDivider: {
    height: "1px",
    margin: "4px 2px",
    backgroundColor: tokens.colorDivider,
  },
  accountMenuItem: {
    width: "100%",
    display: "flex",
    alignItems: "center",
    gap: "8px",
    padding: "7px 10px",
    borderWidth: 0,
    borderStyle: "none",
    borderRadius: tokens.radiusSm,
    backgroundColor: {
      default: "transparent",
      ":hover:not(:disabled)": tokens.colorHover,
    },
    color: tokens.colorText,
    cursor: "pointer",
    fontSize: tokens.fontSizeSm,
    fontWeight: 500,
    textAlign: "left",
    "@media (max-width: 620px)": {
      minHeight: "44px",
    },
  },
  accountMenuItemDanger: {
    color: tokens.colorDanger,
    backgroundColor: {
      default: "transparent",
      ":hover:not(:disabled)": tokens.colorDangerHover,
    },
  },

  menuTrigger: {
    width: "24px",
    height: "24px",
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    marginRight: "4px",
    borderWidth: 0,
    borderStyle: "none",
    borderRadius: tokens.radiusSm,
    backgroundColor: "transparent",
    color: tokens.colorRailMuted,
    cursor: "pointer",
    opacity: 0,
    transition:
      "opacity 120ms ease, background-color 120ms ease, color 120ms ease",
    [stylex.when.ancestor(":hover")]: {
      opacity: 1,
    },
    [stylex.when.ancestor(":focus-within")]: {
      opacity: 1,
    },
    "[data-popup-open]": {
      opacity: 1,
    },
    '[aria-expanded="true"]': {
      opacity: 1,
    },
    ":hover:not(:disabled)": {
      backgroundColor: tokens.colorRailActive,
      color: tokens.colorRailTextEmphasis,
    },
    "@media (max-width: 620px)": {
      width: "44px",
      height: "44px",
      marginRight: 0,
      opacity: 1,
    },
  },
  menuTriggerSurface: {
    color: tokens.colorSubtle,
    ":hover:not(:disabled)": {
      backgroundColor: tokens.colorHoverStrong,
      color: tokens.colorTextEmphasis,
    },
  },
});
