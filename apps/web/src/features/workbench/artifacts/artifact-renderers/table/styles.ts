import * as stylex from "@stylexjs/stylex";

import { tokens } from "@/lib/stylex/tokens.stylex";

/** Style keys of the table artifact renderer and its parts. */
const MONO = "ui-monospace, SFMono-Regular, Menlo, monospace";

/**
 * A body row's tint, set on the `<tr>` and painted by each of its cells. The
 * sticky row number keeps an opaque surface under the tint, so cells that
 * scroll beneath it stay hidden on a hovered or selected row.
 */
const ROW_TINT = "--grafy-table-row-tint";
// Cell type fades as the canvas zooms out, through its colour: the cells keep
// their fills and rules. Unset off the canvas, where the type is solid.
const INK = "var(--cell-micro-text-opacity, 1)";
// Match the 80% glass card plate for opaque sticky cells, with a whisper step
// for sticky headers so tables share the same ground as surrounding cards.
const STICKY_BODY_BG = `color-mix(in srgb, ${tokens.colorSurface} 82%, ${tokens.colorBg})`;
const STICKY_HEADER_BG = `color-mix(in srgb, ${tokens.colorSurfaceSunken} 45%, ${tokens.colorSurface})`;
const ROW_TINT_LAYER = `linear-gradient(var(${ROW_TINT}, transparent), var(${ROW_TINT}, transparent))`;

/** Separates sticky headers from the rows and columns scrolled beneath them. */
export const STICKY_EDGE_SHADOW_COLOR =
  "light-dark(rgba(17, 17, 17, 0.12), rgba(0, 0, 0, 0.55))";

/**
 * Sticky cells meet the scrollport on a fractional pixel at most canvas zoom
 * levels, so a sliver of the cells scrolled beneath them shows through. Each
 * sticky edge reaches past the scrollport, where the overflow clips it.
 */
const STICKY_COVER = {
  content: '""',
  position: "absolute",
  pointerEvents: "none",
  backgroundColor: "inherit",
  backgroundImage: "inherit",
} as const;

export const s = stylex.create({
  tablePreview: {
    display: "grid",
    gap: "6px",
    minWidth: 0,
  },
  tableCanvas: {
    display: "flex",
    flexDirection: "column",
    height: "100%",
    gap: 0,
    minHeight: 0,
  },
  tableCanvasLoading: {
    height: "100%",
    boxSizing: "border-box",
    padding: "16px",
    alignContent: "center",
    justifyItems: "center",
  },
  tableCanvasToolbar: {
    opacity: INK,
    flexShrink: 0,
    flexWrap: "wrap",
    padding: "7px 10px",
    minHeight: "26px",
  },
  tableCanvasPager: {
    opacity: INK,
    flexShrink: 0,
    flexWrap: "wrap",
    padding: "7px 18px 7px 10px",
  },
  // Wrapped onto its own line, the page buttons stay at the trailing edge.
  tableCanvasPagerActions: { marginLeft: "auto" },
  // Holds the rows and anything laid over them. As the preview's grid item it
  // must not take the table's width, or the rows would stop scrolling.
  tableStage: { position: "relative", minWidth: 0 },
  tableCanvasStage: {
    display: "flex",
    flexDirection: "column",
    flex: "1 1 auto",
    minHeight: 0,
  },
  tableCanvasViewport: {
    flex: "1 1 auto",
    minHeight: 0,
    maxHeight: "none",
  },
  // Covers the rows instead of squeezing them, so the value gets the room the
  // table had and the rows keep their scroll position underneath.
  tableCanvasCellDetail: {
    position: "absolute",
    inset: 0,
    zIndex: 4,
    gridTemplateRows: "auto minmax(0, 1fr)",
    gap: "8px",
    padding: "8px 10px 10px",
    borderRadius: 0,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: tokens.colorDivider,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
    backgroundColor: tokens.colorSurface,
  },
  tableSummary: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "10px",
    color: tokens.colorMuted,
    fontSize: "10px",
  },
  tableSummaryMeta: {
    display: "inline-flex",
    alignItems: "center",
    gap: "5px",
    whiteSpace: "nowrap",
  },
  tableSummaryStrong: {
    color: tokens.colorTextEmphasis,
    fontWeight: 700,
  },
  tableSummaryDivider: {
    color: tokens.colorDivider,
  },
  tableToolbarActions: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
  },
  tableViewport: {
    width: "100%",
    maxHeight: "420px",
    overflow: "auto",
    // Lets the empty state size itself to the visible width, not the table's.
    containerType: "inline-size",
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: tokens.colorDivider,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
  },
  dataTable: {
    width: "max-content",
    minWidth: "100%",
    borderCollapse: "separate",
    borderSpacing: 0,
    color: tokens.colorText,
    fontSize: tokens.fontSizeXs,
  },
  tableIndexHeader: {
    position: "sticky",
    top: 0,
    left: 0,
    zIndex: 3,
    width: "42px",
    minWidth: "42px",
    padding: "7px 9px",
    borderRightWidth: 1,
    borderRightStyle: "solid",
    borderRightColor: tokens.colorDivider,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
    backgroundColor: STICKY_HEADER_BG,
    color: `color-mix(in srgb, ${tokens.colorSubtle} calc(${INK} * 100%), transparent)`,
    fontFamily: MONO,
    fontSize: "9px",
    fontWeight: 600,
    textAlign: "right",
    "::before": {
      ...STICKY_COVER,
      top: 0,
      bottom: 0,
      left: "-2px",
      width: "2px",
    },
    "::after": {
      ...STICKY_COVER,
      top: "-2px",
      left: 0,
      right: 0,
      height: "2px",
    },
  },
  tableHeader: {
    position: "sticky",
    top: 0,
    zIndex: 2,
    minWidth: "132px",
    maxWidth: "300px",
    padding: "7px 10px",
    borderRightWidth: 1,
    borderRightStyle: "solid",
    borderRightColor: tokens.colorDivider,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
    backgroundColor: STICKY_HEADER_BG,
    textAlign: "left",
    verticalAlign: "bottom",
    "::after": {
      ...STICKY_COVER,
      top: "-2px",
      left: 0,
      right: 0,
      height: "2px",
    },
  },
  tableHeaderDraggable: {
    cursor: "grab",
    userSelect: "none",
    backgroundColor: {
      default: STICKY_HEADER_BG,
      ":hover": tokens.colorHover,
    },
    ":active": {
      cursor: "grabbing",
    },
  },
  tableHeaderDragging: {
    opacity: 0.5,
  },
  tableHeaderDropBefore: {
    boxShadow: `inset 2px 0 0 ${tokens.colorLinked}`,
  },
  tableHeaderDropBeforeScrolled: {
    boxShadow: `inset 2px 0 0 ${tokens.colorLinked}, 0 6px 8px -6px ${STICKY_EDGE_SHADOW_COLOR}`,
  },
  tableHeaderDropAfter: {
    boxShadow: `inset -2px 0 0 ${tokens.colorLinked}`,
  },
  tableHeaderDropAfterScrolled: {
    boxShadow: `inset -2px 0 0 ${tokens.colorLinked}, 0 6px 8px -6px ${STICKY_EDGE_SHADOW_COLOR}`,
  },
  tableHeaderScrolled: {
    boxShadow: `0 6px 8px -6px ${STICKY_EDGE_SHADOW_COLOR}`,
  },
  tableIndexHeaderScrolled: {
    boxShadow: `0 6px 8px -6px ${STICKY_EDGE_SHADOW_COLOR}, 6px 0 8px -6px ${STICKY_EDGE_SHADOW_COLOR}`,
  },
  tableHeaderTitle: {
    display: "block",
    overflow: "hidden",
    color: `color-mix(in srgb, ${tokens.colorTextEmphasis} calc(${INK} * 100%), transparent)`,
    fontWeight: 700,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  tableHeaderType: {
    display: "block",
    marginTop: "2px",
    color: `color-mix(in srgb, ${tokens.colorSubtle} calc(${INK} * 100%), transparent)`,
    fontFamily: MONO,
    fontSize: "9px",
    fontWeight: 500,
  },
  tableIndexCell: {
    position: "sticky",
    left: 0,
    zIndex: 1,
    width: "42px",
    minWidth: "42px",
    padding: "6px 9px",
    borderRightWidth: 1,
    borderRightStyle: "solid",
    borderRightColor: tokens.colorDivider,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
    backgroundColor: STICKY_BODY_BG,
    backgroundImage: ROW_TINT_LAYER,
    color: `color-mix(in srgb, ${tokens.colorSubtle} calc(${INK} * 100%), transparent)`,
    fontFamily: MONO,
    fontSize: "9px",
    textAlign: "right",
    "::before": {
      ...STICKY_COVER,
      top: 0,
      bottom: 0,
      left: "-2px",
      width: "2px",
    },
  },
  tableIndexCellScrolled: {
    boxShadow: `6px 0 8px -6px ${STICKY_EDGE_SHADOW_COLOR}`,
  },
  // Marks a selected row at its number, where the tint alone is faint.
  tableIndexCellSelected: {
    boxShadow: `inset 3px 0 0 ${tokens.colorLinked}`,
  },
  tableIndexCellSelectedScrolled: {
    boxShadow: `inset 3px 0 0 ${tokens.colorLinked}, 6px 0 8px -6px ${STICKY_EDGE_SHADOW_COLOR}`,
  },
  tableCell: {
    minWidth: "132px",
    maxWidth: "300px",
    padding: "6px 10px",
    overflow: "hidden",
    borderRightWidth: 1,
    borderRightStyle: "solid",
    borderRightColor: tokens.colorDivider,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
    backgroundImage: ROW_TINT_LAYER,
    color: `color-mix(in srgb, ${tokens.colorText} calc(${INK} * 100%), transparent)`,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    verticalAlign: "top",
  },
  tableRow: {
    [ROW_TINT]: { default: "transparent", ":hover": tokens.colorHover },
  },
  /** The record in hand, here or in a linked pane: the shared linked colour. */
  tableRowSelected: {
    [ROW_TINT]: tokens.colorLinkedSoft,
  },
  tableRowHighlighted: {
    [ROW_TINT]: tokens.colorHoverStrong,
  },
  tableRowInteractive: {
    cursor: "pointer",
    outlineWidth: { default: 0, ":focus-visible": "2px" },
    outlineStyle: "solid",
    outlineColor: tokens.colorAccent,
    outlineOffset: "-2px",
  },
  tableCellCode: { fontFamily: MONO, fontSize: "10px" },
  tableCellNumeric: { textAlign: "right", fontVariantNumeric: "tabular-nums" },
  /** Plain-text algorithm match verdict (`Match`), secondary to `Your decision`. */
  tableCellMatchStatus: {
    color: `color-mix(in srgb, ${tokens.colorMuted} calc(${INK} * 100%), transparent)`,
  },
  tableCellNull: {
    color: `color-mix(in srgb, ${tokens.colorSubtle} calc(${INK} * 100%), transparent)`,
    fontStyle: "italic",
  },
  tableCellEditable: {
    cursor: "text",
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccent}`,
    },
    outlineOffset: "-2px",
  },
  tableCellEdited: {
    backgroundColor: tokens.colorWarningSoft,
    boxShadow: `inset 2px 0 0 ${tokens.colorWarning}`,
  },
  tableCellEditing: {
    padding: "2px 4px",
    overflow: "visible",
  },
  tableCellInput: {
    minWidth: "80px",
    fontSize: "inherit",
    textAlign: "inherit",
  },
  tableReviewBanners: {
    flexShrink: 0,
    display: "grid",
    minWidth: 0,
  },
  tableStatusHeader: {
    position: "sticky",
    top: 0,
    left: "42px",
    zIndex: 3,
    width: "118px",
    minWidth: "118px",
    maxWidth: "140px",
    padding: "7px 10px",
    borderRightWidth: 1,
    borderRightStyle: "solid",
    borderRightColor: tokens.colorDivider,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
    backgroundColor: STICKY_HEADER_BG,
    textAlign: "left",
    verticalAlign: "bottom",
    "::after": {
      ...STICKY_COVER,
      top: "-2px",
      left: 0,
      right: 0,
      height: "2px",
    },
  },
  tableStatusCell: {
    position: "sticky",
    left: "42px",
    zIndex: 1,
    width: "118px",
    minWidth: "118px",
    maxWidth: "140px",
    padding: "5px 8px",
    borderRightWidth: 1,
    borderRightStyle: "solid",
    borderRightColor: tokens.colorDivider,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
    backgroundColor: STICKY_BODY_BG,
    backgroundImage: ROW_TINT_LAYER,
    verticalAlign: "middle",
    whiteSpace: "nowrap",
  },
  tableStatusGroup: {
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    maxWidth: "100%",
  },
  tableStatusPill: {
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    padding: "1px 6px",
    borderRadius: "999px",
    fontSize: "10px",
    fontWeight: 600,
    lineHeight: 1.5,
  },
  tableStatusPending: {
    backgroundColor: tokens.colorSurfaceRaised,
    color: tokens.colorMuted,
  },
  tableStatusHandback: {
    backgroundColor: tokens.colorWarningSoft,
    color: tokens.colorWarning,
  },
  tableStatusVerified: {
    backgroundColor: tokens.colorSuccessSoft,
    color: tokens.colorSuccess,
  },
  tableStatusRejected: {
    backgroundColor: tokens.colorDangerHover,
    color: tokens.colorDanger,
  },
  tableStatusAuto: {
    backgroundColor: tokens.colorInfoSoft,
    color: tokens.colorInfo,
  },
  tableStatusDirtyDot: {
    width: "6px",
    height: "6px",
    borderRadius: "999px",
    backgroundColor: tokens.colorLinked,
    flexShrink: 0,
  },
  tableStatusNewData: {
    color: tokens.colorWarning,
    fontSize: "9px",
    fontWeight: 600,
  },
  tableEmptyAction: {
    marginTop: "8px",
  },
  tableEmpty: {
    padding: 0,
  },
  // Pinned to the visible width, so a wide table still centers the message.
  tableEmptyMessage: {
    opacity: INK,
    position: "sticky",
    left: 0,
    boxSizing: "border-box",
    width: "100cqi",
    padding: "28px 14px",
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
    textAlign: "center",
  },
  tableLimit: {
    color: tokens.colorSubtle,
    fontSize: "10px",
  },
  tablePager: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "10px",
    minWidth: 0,
  },
  tablePagerMeta: {
    display: "flex",
    alignItems: "center",
    gap: "9px",
    minWidth: 0,
  },
  tablePagerActions: {
    display: "flex",
    alignItems: "center",
    gap: "3px",
  },
  tablePageIndicator: {
    minWidth: "74px",
    color: tokens.colorMuted,
    fontSize: "10px",
    textAlign: "center",
    whiteSpace: "nowrap",
  },
  jsonCode: {
    margin: 0,
    fontFamily: MONO,
    fontSize: "10px",
    lineHeight: 1.55,
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
  },
  columnPickerCount: {
    color: tokens.colorSubtle,
    fontFamily: MONO,
    fontSize: "9px",
  },
  columnPickerPositioner: {
    zIndex: 30,
  },
  columnPickerPopup: {
    width: "288px",
    padding: "9px",
    outline: "none",
  },
  columnPickerHeader: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: "8px",
    paddingInline: "3px",
    paddingBottom: "7px",
  },
  columnPickerTitle: {
    color: tokens.colorTextEmphasis,
    fontSize: "10px",
    fontWeight: 750,
  },
  columnPickerHint: {
    color: tokens.colorSubtle,
    fontSize: "9px",
  },
  columnPickerList: {
    maxHeight: "260px",
    display: "grid",
    gap: "1px",
    overflowY: "auto",
    paddingBlock: "3px",
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: tokens.colorDivider,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
  },
  columnPickerRow: {
    display: "grid",
    gridTemplateColumns: "14px minmax(0, 1fr) auto auto",
    alignItems: "center",
    gap: "6px",
    padding: "4px 4px",
    borderRadius: "5px",
    fontSize: "10px",
    backgroundColor: {
      default: "transparent",
      ":hover": tokens.colorHover,
    },
  },
  columnPickerRowStepOnly: {
    gridTemplateColumns: "minmax(0, 1fr) auto auto",
  },
  columnPickerRowStatic: {
    gridTemplateColumns: "minmax(0, 1fr) auto",
  },
  columnPickerRowDragging: {
    opacity: 0.45,
  },
  columnPickerRowDropBefore: {
    boxShadow: `inset 0 2px 0 ${tokens.colorLinked}`,
  },
  columnPickerRowDropAfter: {
    boxShadow: `inset 0 -2px 0 ${tokens.colorLinked}`,
  },
  columnPickerGrip: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    color: tokens.colorSubtle,
    cursor: "grab",
    flexShrink: 0,
    ":active": {
      cursor: "grabbing",
    },
  },
  columnPickerCheckbox: {
    minWidth: 0,
    width: "100%",
    overflow: "hidden",
    fontSize: "11px",
  },
  columnPickerLabel: {
    display: "block",
    minWidth: 0,
    overflow: "hidden",
    color: tokens.colorText,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  columnPickerLabelHidden: {
    color: tokens.colorMuted,
  },
  columnPickerOptionType: {
    color: tokens.colorSubtle,
    fontFamily: MONO,
    fontSize: "9px",
    whiteSpace: "nowrap",
  },
  columnPickerMoveActions: {
    display: "inline-flex",
    alignItems: "center",
    gap: "1px",
    flexShrink: 0,
  },
  columnPickerMoveButton: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "18px",
    height: "18px",
    padding: 0,
    borderWidth: 0,
    borderRadius: "4px",
    backgroundColor: {
      default: "transparent",
      ":hover:not(:disabled)": tokens.colorHoverStrong,
    },
    color: {
      default: tokens.colorMuted,
      ":hover:not(:disabled)": tokens.colorTextEmphasis,
      ":disabled": tokens.colorSubtle,
    },
    opacity: {
      default: 0.72,
      ":hover:not(:disabled)": 1,
      ":focus-visible": 1,
      ":disabled": 0.25,
    },
    cursor: {
      default: "pointer",
      ":disabled": "default",
    },
    outlineWidth: { default: 0, ":focus-visible": "2px" },
    outlineStyle: "solid",
    outlineColor: tokens.colorAccent,
    outlineOffset: "-1px",
  },
  columnPickerFooter: {
    display: "flex",
    justifyContent: "space-between",
    gap: "6px",
    paddingTop: "7px",
  },
  tableCellDetail: {
    display: "grid",
    gap: "6px",
    padding: "8px",
    borderRadius: "7px",
    backgroundColor: tokens.colorSurfaceSunken,
  },
  tableCellDetailHeader: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "8px",
    minWidth: 0,
    color: tokens.colorMuted,
    fontSize: "10px",
  },
  tableCellDetailTitle: {
    display: "flex",
    alignItems: "baseline",
    gap: "6px",
    minWidth: 0,
    overflow: "hidden",
    whiteSpace: "nowrap",
  },
  tableCellDetailName: {
    overflow: "hidden",
    color: tokens.colorTextEmphasis,
    fontWeight: 600,
    textOverflow: "ellipsis",
  },
  tableCellDetailLength: {
    flexShrink: 0,
    color: tokens.colorSubtle,
    fontFamily: MONO,
    fontSize: "9px",
  },
});
