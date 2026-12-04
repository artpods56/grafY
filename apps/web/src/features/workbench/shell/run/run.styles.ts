import * as stylex from "@stylexjs/stylex";

import { tokens } from "@/lib/stylex/tokens.stylex";

/** The Run button, its menu, Before you run, the run strip and progress line. */
export const runStyles = stylex.create({
  split: {
    display: "inline-flex",
    alignItems: "stretch",
    flexShrink: 0,
    gap: "1px",
  },
  main: {
    position: "relative",
    borderTopRightRadius: 0,
    borderBottomRightRadius: 0,
    whiteSpace: "nowrap",
  },
  mainAlone: {
    position: "relative",
    whiteSpace: "nowrap",
  },
  caret: {
    borderTopLeftRadius: 0,
    borderBottomLeftRadius: 0,
    paddingInline: "6px",
  },
  /** The amber dot: some steps can't run yet. */
  dot: {
    position: "absolute",
    top: "3px",
    right: "3px",
    width: "7px",
    height: "7px",
    borderRadius: "999px",
    backgroundColor: tokens.colorWarning,
    boxShadow: `0 0 0 2px ${tokens.colorSurface}`,
    pointerEvents: "none",
  },
  others: {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    flexShrink: 0,
    height: "24px",
    paddingInline: tokens.space2,
    borderRadius: "999px",
    borderWidth: 0,
    backgroundColor: tokens.colorInfoSoft,
    color: tokens.colorText,
    fontSize: tokens.fontSizeXs,
    whiteSpace: "nowrap",
    cursor: "pointer",
  },
  compactButton: {
    minWidth: "44px",
    height: "36px",
    whiteSpace: "nowrap",
  },
  /** The 2px line along the bottom edge of the project bar. */
  progressLine: {
    position: "absolute",
    insetInline: 0,
    bottom: "-1px",
    height: "2px",
    pointerEvents: "none",
  },
  strip: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    position: "relative",
    boxSizing: "border-box",
    minHeight: "44px",
    paddingInline:
      "calc(12px + env(safe-area-inset-left, 0px)) calc(8px + env(safe-area-inset-right, 0px))",
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: tokens.colorBorder,
    backgroundColor: tokens.colorSurfaceElevated,
    fontSize: tokens.fontSizeSm,
    color: tokens.colorText,
  },
  stripText: {
    flex: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  stripLine: {
    position: "absolute",
    insetInline: 0,
    top: 0,
    height: "2px",
  },
  menuNote: {
    paddingBlock: "4px",
    paddingInline: tokens.space2,
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
    maxWidth: "280px",
  },
  blockedRow: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    paddingBlock: "4px",
    paddingInline: tokens.space2,
    fontSize: tokens.fontSizeXs,
    color: tokens.colorText,
    maxWidth: "320px",
  },
  blockedText: { flex: 1, minWidth: 0 },
  /** Before you run. */
  preflight: {
    display: "grid",
    gap: tokens.space3,
  },
  preflightLead: {
    margin: 0,
    fontSize: tokens.fontSizeSm,
    color: tokens.colorMuted,
  },
  preflightList: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    display: "grid",
    gap: tokens.space2,
  },
  preflightItem: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    flexWrap: "wrap",
    paddingBlock: tokens.space2,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
  },
  preflightSentence: {
    flex: "1 1 200px",
    minWidth: 0,
    fontSize: tokens.fontSizeSm,
  },
  preflightFixes: {
    display: "flex",
    gap: tokens.space1,
    flexShrink: 0,
  },
  actions: {
    display: "flex",
    justifyContent: "flex-end",
    gap: tokens.space2,
    flexWrap: "wrap",
  },
  sheetBody: {
    padding: tokens.space3,
    display: "grid",
    gap: tokens.space3,
  },
});
