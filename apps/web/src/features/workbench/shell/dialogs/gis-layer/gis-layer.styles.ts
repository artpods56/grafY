import * as stylex from "@stylexjs/stylex";

import { breakpoints } from "@/lib/stylex/breakpoints.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

/**
 * Styles for the Add map layer dialog (§3.2). Tokens and `light-dark()` only:
 * no raw hex, and every hover is keyed `:hover:not(:disabled)` so a disabled
 * control never paints its hover colour.
 *
 * The split pane is a vertical left rail on desktop and a horizontal scroll
 * strip under `breakpoints.compact` (720px wide or 500px tall), matching
 * `COMPACT_QUERY` in `src/lib/breakpoints.ts`.
 */
export const gisLayerStyles = stylex.create({
  /** The form fills the modal body; the split pane scrolls inside it. */
  form: {
    display: "flex",
    flexDirection: "column",
    flex: 1,
    minHeight: 0,
  },
  /** Desktop: rail beside the panel. Compact: strip above the panel. */
  split: {
    display: "flex",
    flexDirection: {
      default: "row",
      [breakpoints.compact]: "column",
    },
    flex: 1,
    minHeight: 0,
  },
  /** The tab rail: a fixed-width column on desktop, a scroll strip on compact. */
  rail: {
    flexShrink: 0,
    display: "flex",
    flexDirection: {
      default: "column",
      [breakpoints.compact]: "row",
    },
    gap: tokens.space1,
    padding: tokens.space2,
    overflowX: {
      default: "visible",
      [breakpoints.compact]: "auto",
    },
    overflowY: {
      default: "auto",
      [breakpoints.compact]: "hidden",
    },
    borderRightWidth: {
      default: "1px",
      [breakpoints.compact]: 0,
    },
    borderRightStyle: {
      default: "solid",
      [breakpoints.compact]: "none",
    },
    borderRightColor: tokens.colorDivider,
    borderBottomWidth: {
      default: 0,
      [breakpoints.compact]: "1px",
    },
    borderBottomStyle: {
      default: "none",
      [breakpoints.compact]: "solid",
    },
    borderBottomColor: tokens.colorDivider,
    width: {
      default: "180px",
      [breakpoints.compact]: "auto",
    },
  },
  /** One tab: icon plus text, never a pill. */
  tab: {
    // The compact strip scrolls; a tab keeps its whole label.
    flexShrink: 0,
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    paddingTop: tokens.space2,
    paddingBottom: tokens.space2,
    paddingLeft: tokens.space3,
    paddingRight: tokens.space3,
    borderWidth: 0,
    borderRadius: tokens.radiusMd,
    backgroundColor: {
      default: "transparent",
      "@media (hover: hover) and (pointer: fine)": {
        ":hover:not(:disabled)": tokens.colorHover,
      },
    },
    color: {
      default: tokens.colorMuted,
      "[aria-selected=true]": tokens.colorTextEmphasis,
    },
    fontFamily: "inherit",
    fontSize: tokens.fontSizeSm,
    fontWeight: {
      default: 500,
      "[aria-selected=true]": 600,
    },
    textAlign: "left",
    whiteSpace: {
      default: "normal",
      [breakpoints.compact]: "nowrap",
    },
    cursor: "pointer",
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
    outlineOffset: "-2px",
    boxShadow: {
      default: "none",
      "[aria-selected=true]": `inset 0 0 0 1px ${tokens.colorAccentBorder}`,
    },
  },
  tabIcon: {
    flexShrink: 0,
    display: "inline-flex",
  },
  /** The scrollable panel that holds the active tab's content. */
  panel: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    overflowY: "auto",
    padding: tokens.space4,
    display: "flex",
    flexDirection: "column",
    gap: tokens.space4,
  },
  /** A labelled group of fields inside a tab panel. */
  fieldGroup: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.space3,
    minWidth: 0,
  },
  /** A row of bound fields (west/south/east/north). */
  boundRow: {
    display: "grid",
    gridTemplateColumns: {
      default: "repeat(4, minmax(0, 1fr))",
      [breakpoints.compact]: "repeat(2, minmax(0, 1fr))",
    },
    gap: tokens.space2,
  },
  /** The drop zone for file tabs. */
  dropZone: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: tokens.space2,
    padding: tokens.space5,
    borderWidth: "1px",
    borderStyle: "dashed",
    borderRadius: tokens.radiusMd,
    borderColor: {
      default: tokens.colorBorder,
      "[data-drag-active=true]": tokens.colorAccentBorder,
    },
    backgroundColor: {
      default: "transparent",
      "[data-drag-active=true]": tokens.colorAccentSoft,
    },
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeSm,
    textAlign: "center",
  },
  /** The ready-file row: name plus a remove button. */
  fileReady: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    paddingTop: tokens.space2,
    paddingBottom: tokens.space2,
    paddingLeft: tokens.space3,
    paddingRight: tokens.space3,
    borderRadius: tokens.radiusMd,
    backgroundColor: tokens.colorSurfaceRaised,
    fontSize: tokens.fontSizeSm,
    color: tokens.colorText,
  },
  fileReadyName: {
    flex: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  /** The Library picker list. */
  libraryList: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.space1,
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  libraryItem: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    width: "100%",
    paddingTop: tokens.space2,
    paddingBottom: tokens.space2,
    paddingLeft: tokens.space3,
    paddingRight: tokens.space3,
    borderWidth: 0,
    borderRadius: tokens.radiusMd,
    backgroundColor: {
      default: "transparent",
      "@media (hover: hover) and (pointer: fine)": {
        ":hover:not(:disabled)": tokens.colorHover,
      },
    },
    color: tokens.colorText,
    fontFamily: "inherit",
    fontSize: tokens.fontSizeSm,
    textAlign: "left",
    cursor: "pointer",
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
    outlineOffset: "-2px",
  },
  libraryItemName: {
    flex: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  /** The collapsible advanced section toggle. */
  advancedToggle: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: tokens.colorMuted,
    fontFamily: "inherit",
    fontSize: tokens.fontSizeSm,
    fontWeight: 500,
    cursor: "pointer",
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
    outlineOffset: "2px",
    ":hover:not(:disabled)": {
      color: tokens.colorText,
    },
  },
  /** The dialog's own action row, matching the WorkbenchModal footer rhythm. */
  actions: {
    flexShrink: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: tokens.space3,
    paddingTop: tokens.space2,
    paddingBottom: {
      default: tokens.space3,
      "@media (max-width: 620px)": `calc(${tokens.space3} + env(safe-area-inset-bottom, 0px))`,
    },
    paddingLeft: {
      default: tokens.space4,
      "@media (max-width: 620px)": `calc(${tokens.space4} + env(safe-area-inset-left, 0px))`,
    },
    paddingRight: {
      default: tokens.space4,
      "@media (max-width: 620px)": `calc(${tokens.space4} + env(safe-area-inset-right, 0px))`,
    },
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: tokens.colorDivider,
  },
  /** Inline hint text under a control. */
  hint: {
    margin: 0,
    color: tokens.colorSubtle,
    fontSize: tokens.fontSizeXs,
    lineHeight: 1.45,
  },
  /** A section heading inside a tab panel. */
  sectionLabel: {
    margin: 0,
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
    fontWeight: 600,
  },
});
