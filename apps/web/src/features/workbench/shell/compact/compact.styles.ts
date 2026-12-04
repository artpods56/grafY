import * as stylex from "@stylexjs/stylex";

import { breakpoints } from "@/lib/stylex/breakpoints.stylex";
import { layers } from "@/lib/stylex/layers.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

/**
 * The compact frame's bars and sheets (§3.2, §3.4): the 56px tab bar, the
 * 72px selection action bar that replaces it, and the 48px sheet rows.
 *
 * Every control here owns one 44px target rule covering the workbench's 720px
 * family (`phoneTouch.rail`'s query), the whole compact tier (a phone on its
 * side is wider than 720) and a coarse pointer. StyleX keeps only the last rule
 * per property, so `phoneTouch.rail` and a local coarse rule cannot be
 * composed; this one rule holds all three queries instead.
 */
export const compactStyles = stylex.create({
  target: {
    minWidth: {
      default: "unset",
      "@media (max-width: 720px)": "44px",
      [breakpoints.compact]: "44px",
      [breakpoints.coarse]: "44px",
    },
    minHeight: {
      default: "unset",
      "@media (max-width: 720px)": "44px",
      [breakpoints.compact]: "44px",
      [breakpoints.coarse]: "44px",
    },
  },
  /** The run strip: just above the tab bar while your Run is active. */
  runStrip: {
    position: "absolute",
    zIndex: layers.frame,
    insetInline: 0,
    bottom: "var(--grafy-bottom-bar-height, 56px)",
  },
  /** The bottom row the tab bar and the selection action bar share. */
  bottomBar: {
    position: "absolute",
    zIndex: layers.frame,
    insetInline: 0,
    bottom: 0,
    boxSizing: "border-box",
    paddingBottom: "env(safe-area-inset-bottom, 0px)",
    paddingInline:
      "env(safe-area-inset-left, 0px) env(safe-area-inset-right, 0px)",
    backgroundColor: tokens.colorSurface,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: tokens.colorDivider,
    color: tokens.colorMuted,
  },
  tabBar: {
    height: "var(--grafy-bottom-bar-height, 56px)",
    display: "flex",
    alignItems: "stretch",
  },
  tab: {
    position: "relative",
    flex: "1 1 0",
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: "2px",
    padding: 0,
    margin: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: {
      default: tokens.colorMuted,
      ":hover:not(:disabled)": tokens.colorTextEmphasis,
    },
    fontFamily: "inherit",
    fontSize: tokens.fontSizeXs,
    fontWeight: 500,
    lineHeight: "14px",
    cursor: "pointer",
    WebkitTapHighlightColor: "transparent",
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
    outlineOffset: "-2px",
  },
  tabActive: {
    color: {
      default: tokens.colorTextEmphasis,
      ":hover:not(:disabled)": tokens.colorTextEmphasis,
    },
    "::before": {
      content: '""',
      position: "absolute",
      top: 0,
      insetInline: "30%",
      height: "2px",
      borderRadius: "1px",
      backgroundColor: tokens.colorAccent,
    },
  },
  tabLabel: {
    maxWidth: "100%",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    // Landscape: 48px rows keep the icon and drop the words.
    display: { default: "block", "@media (max-height: 500px)": "none" },
  },
  /** The round ＋ in the middle of the tab bar. */
  addDisc: {
    width: "36px",
    height: "36px",
    display: "grid",
    placeItems: "center",
    borderRadius: "999px",
    backgroundColor: tokens.colorAccent,
    color: tokens.colorOnAccent,
  },
  ring: {
    position: "absolute",
    top: "6px",
    insetInlineEnd: "calc(50% - 18px)",
    width: "10px",
    height: "10px",
    boxSizing: "border-box",
    borderRadius: "999px",
    borderWidth: "1.5px",
    borderStyle: "solid",
    borderColor: tokens.colorAccent,
    borderTopColor: "transparent",
    animationName: "grafy-spin",
    animationDuration: {
      default: "1s",
      "@media (prefers-reduced-motion: reduce)": "0s",
    },
    animationIterationCount: "infinite",
    animationTimingFunction: "linear",
  },
  count: {
    position: "absolute",
    top: "4px",
    insetInlineEnd: "calc(50% - 22px)",
    minWidth: "16px",
    height: "16px",
    paddingInline: "4px",
    boxSizing: "border-box",
    borderRadius: "999px",
    backgroundColor: tokens.colorAccent,
    color: tokens.colorOnAccent,
    fontSize: "10px",
    fontWeight: 600,
    lineHeight: "16px",
    textAlign: "center",
  },
  /* The selection action bar: a 24px label row over 48px of commands. */
  selectionBar: {
    zIndex: layers.overlayPanel,
    display: "flex",
    flexDirection: "column",
    boxShadow: tokens.shadowNodeRaised,
  },
  selectionLabelRow: {
    height: "28px",
    display: "flex",
    alignItems: "center",
    gap: tokens.space1,
    paddingInline: tokens.space1,
    color: tokens.colorText,
    fontSize: tokens.fontSizeSm,
  },
  selectionLabel: {
    flex: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    textAlign: "center",
  },
  selectionName: {
    color: tokens.colorTextEmphasis,
    fontWeight: 600,
  },
  selectionCommands: {
    height: "48px",
    display: "flex",
    alignItems: "stretch",
  },
  /* Sheet rows (§4 F21): icon 20 + label 14 in 48px rows. */
  rows: {
    display: "flex",
    flexDirection: "column",
    paddingBlock: tokens.space1,
  },
  row: {
    boxSizing: "border-box",
    width: "100%",
    minHeight: "48px",
    display: "flex",
    alignItems: "center",
    gap: tokens.space3,
    paddingInline: tokens.space4,
    paddingBlock: tokens.space1,
    margin: 0,
    borderWidth: 0,
    backgroundColor: {
      default: "transparent",
      ":hover:not(:disabled)": tokens.colorHover,
      ":active:not(:disabled)": tokens.colorHoverStrong,
    },
    color: { default: tokens.colorText, ":disabled": tokens.colorTextDisabled },
    fontFamily: "inherit",
    fontSize: tokens.fontSizeBase,
    textAlign: "start",
    cursor: { default: "pointer", ":disabled": "default" },
    WebkitTapHighlightColor: "transparent",
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
    outlineOffset: "-2px",
  },
  rowDanger: {
    color: {
      default: tokens.colorDanger,
      ":disabled": tokens.colorTextDisabled,
    },
  },
  rowChecked: {
    fontWeight: 600,
    color: tokens.colorTextEmphasis,
  },
  rowIcon: {
    flexShrink: 0,
    width: "20px",
    display: "grid",
    placeItems: "center",
  },
  rowText: {
    flex: 1,
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    gap: "2px",
  },
  rowLabel: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  rowReason: {
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeSm,
    whiteSpace: "normal",
  },
  rowTrailing: {
    flexShrink: 0,
    color: tokens.colorMuted,
  },
  groupLabel: {
    margin: 0,
    paddingInline: tokens.space4,
    paddingTop: tokens.space3,
    paddingBottom: tokens.space1,
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
    fontWeight: 600,
  },
  separator: {
    height: "1px",
    marginBlock: tokens.space1,
    borderWidth: 0,
    backgroundColor: tokens.colorDivider,
  },
  note: {
    margin: 0,
    paddingInline: tokens.space4,
    paddingBlock: tokens.space2,
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeSm,
  },
});
