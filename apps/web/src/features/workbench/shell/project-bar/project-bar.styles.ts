import * as stylex from "@stylexjs/stylex";

import { breakpoints } from "@/lib/stylex/breakpoints.stylex";
import { layers } from "@/lib/stylex/layers.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

/** The project bar (§4 F1, §3.4): 48px over the canvas. */
export const projectBarStyles = stylex.create({
  bar: {
    position: "absolute",
    top: 0,
    insetInline: 0,
    zIndex: layers.frame,
    boxSizing: "border-box",
    height: "var(--grafy-project-bar-height, 48px)",
    display: "flex",
    alignItems: "center",
    gap: tokens.space1,
    paddingInline: tokens.space2,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
    backgroundColor: tokens.colorSurface,
    backgroundImage: `linear-gradient(${tokens.colorSurface}, ${tokens.colorBg})`,
    boxShadow: tokens.shadowNode,
    color: tokens.colorText,
    minWidth: 0,
  },
  /* Compact (§4 F1): ‹ · title block · Run, under the notch. */
  barCompact: {
    height:
      "calc(var(--grafy-project-bar-height, 52px) + env(safe-area-inset-top, 0px))",
    paddingTop: "env(safe-area-inset-top, 0px)",
    paddingInline:
      "calc(4px + env(safe-area-inset-left, 0px)) calc(8px + env(safe-area-inset-right, 0px))",
    gap: tokens.space1,
  },
  back: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    width: "44px",
    height: "44px",
    borderRadius: tokens.radiusMd,
    color: tokens.colorTextEmphasis,
    textDecoration: "none",
    backgroundColor: {
      default: "transparent",
      ":hover": tokens.colorHover,
    },
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
  },
  titleBlock: {
    flex: 1,
    minWidth: 0,
    minHeight: "44px",
    display: "flex",
    flexDirection: "column",
    justifyContent: "center",
    gap: "1px",
    cursor: "pointer",
  },
  titleButton: {
    display: "flex",
    alignItems: "center",
    gap: "2px",
    minWidth: 0,
    maxWidth: "100%",
    padding: 0,
    margin: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: tokens.colorTextEmphasis,
    fontFamily: "inherit",
    fontSize: tokens.fontSizeBase,
    fontWeight: 600,
    lineHeight: "18px",
    textAlign: "start",
    cursor: "pointer",
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
  },
  titleName: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  titleMeta: {
    display: "flex",
    alignItems: "center",
    gap: "4px",
    minWidth: 0,
    overflow: "hidden",
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
    lineHeight: "14px",
    whiteSpace: "nowrap",
  },
  titleGraph: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  runSlot: {
    display: "flex",
    alignItems: "center",
    // Reserve the entire split button, including the menu next to a long
    // graph name. The breadcrumb can shorten as space runs out.
    flexShrink: 0,
  },
  /* The Y's box: 2px less on its end, so the first chevron sits as far from
   * it as every crumb's chevron sits from its own name (see `trigger`). */
  home: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    height: "32px",
    paddingInline: "4px 2px",
    borderRadius: tokens.radiusSm,
    color: tokens.colorTextEmphasis,
    textDecoration: "none",
    backgroundColor: {
      default: "transparent",
      ":hover": tokens.colorHover,
    },
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
  },
  crumbSeparator: {
    flexShrink: 0,
    color: tokens.colorSubtle,
    fontSize: tokens.fontSizeSm,
  },
  /** The Workspace stays visible while there is room for docked panels. */
  crumb: {
    display: { default: "none", [breakpoints.wide]: "inline-flex" },
    minWidth: 0,
    alignItems: "center",
    gap: tokens.space1,
  },
  crumbAlways: { display: "inline-flex" },
  /** The row's item fills a `MenuRow`, leaving the ⋯ its end. */
  rowItem: { flex: 1, minWidth: 0 },
  /*
   * A crumb: `› Name`. Even rhythm along the bar: the chevron's own ~4.5px of
   * empty box plus the 8px gap puts its name ~12.5px away, and the bar's 4px
   * gap plus the 4px net end spacing plus that same ~4.5px puts the next
   * chevron ~12.5px away too. The hover/focus plate bleeds outward via
   * negative inline margins (`-4px` start, `-2px` end) so the chevron has
   * breathing room inside the plate (even when rotated to `v`) without
   * disturbing the resting rhythm.
   */
  trigger: {
    display: "inline-flex",
    alignItems: "center",
    gap: tokens.space2,
    minWidth: 0,
    height: "32px",
    paddingInline: "4px 6px",
    marginBlock: 0,
    marginInlineStart: "-4px",
    marginInlineEnd: "-2px",
    borderWidth: 0,
    borderRadius: tokens.radiusSm,
    backgroundColor: {
      default: "transparent",
      ":hover:not(:disabled)": tokens.colorHover,
    },
    color: "inherit",
    fontFamily: "inherit",
    fontSize: tokens.fontSizeSm,
    fontWeight: 500,
    cursor: "pointer",
    whiteSpace: "nowrap",
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
  },
  touch: {
    minHeight: { default: "unset", [breakpoints.coarse]: "44px" },
  },
  name: {
    fontWeight: 600,
    maxWidth: "320px",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  truncate: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    maxWidth: "200px",
  },
  crumbChevron: {
    flexShrink: 0,
    color: tokens.colorSubtle,
    transitionProperty: "transform",
    transitionDuration: {
      default: "120ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
  },
  crumbChevronOpen: {
    transform: "rotate(90deg)",
    color: tokens.colorText,
  },
  menuCaret: {
    flexShrink: 0,
    color: tokens.colorMuted,
  },
  crumbs: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space1,
    minWidth: 0,
  },
  context: {
    display: "inline-flex",
    alignItems: "center",
    gap: tokens.space2,
    minWidth: 0,
    color: tokens.colorTextEmphasis,
    fontSize: tokens.fontSizeSm,
    fontWeight: 500,
    whiteSpace: "nowrap",
  },
  modeSlot: {
    display: "flex",
    alignItems: "center",
    minWidth: 0,
    flexShrink: 1,
    marginInlineStart: tokens.space1,
  },
  spacer: {
    flex: 1,
    minWidth: tokens.space2,
  },
  sync: {
    flexShrink: 0,
    maxWidth: { default: "min(17vw, 256px)", [breakpoints.compact]: "45%" },
    overflow: "hidden",
    textOverflow: "ellipsis",
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
    whiteSpace: "nowrap",
  },
  syncWarning: {
    color: tokens.colorWarning,
    fontWeight: 500,
  },
  avatars: {
    display: "inline-flex",
    alignItems: "center",
    flexShrink: 0,
    paddingInlineStart: tokens.space2,
  },
  avatarSlot: {
    display: "inline-flex",
    marginInlineStart: { default: "-6px", ":first-child": 0 },
  },
  menuNote: {
    paddingInline: tokens.space3,
    paddingBlock: tokens.space1,
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
    maxWidth: "280px",
  },
});

/** Production segmented pill for Canvas and Project Views, plus anchored View search popover. */
export const viewBarStyles = stylex.create({
  row: {
    display: "flex",
    alignItems: "center",
    minWidth: 0,
    gap: tokens.space1,
  },
  well: {
    display: "flex",
    alignItems: "center",
    gap: "2px",
    padding: "2px",
    minWidth: 0,
    boxSizing: "border-box",
    borderRadius: tokens.radiusLg,
    backgroundColor: tokens.colorSurfaceSunken,
    boxShadow: `inset 0 0 0 1px ${tokens.colorDivider}`,
  },
  /* Hairline divider between adjacent inactive segments inside the pill. */
  divider: {
    flexShrink: 0,
    width: "1px",
    height: "12px",
    backgroundColor: tokens.colorDivider,
    marginInline: "1px",
  },
  tab: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    gap: tokens.space1,
    height: "24px",
    paddingInline: "10px",
    minWidth: 0,
    boxSizing: "border-box",
    borderWidth: 0,
    borderRadius: tokens.radiusMd,
    backgroundColor: {
      default: "transparent",
      ":hover:not(:disabled)": tokens.colorHover,
    },
    color: {
      default: tokens.colorMuted,
      ":hover:not(:disabled)": tokens.colorText,
      ":disabled": tokens.colorTextDisabled,
    },
    fontFamily: "inherit",
    fontSize: tokens.fontSizeXs,
    fontWeight: 600,
    whiteSpace: "nowrap",
    cursor: {
      default: "pointer",
      ":disabled": "not-allowed",
    },
    minHeight: { default: "unset", [breakpoints.coarse]: "36px" },
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
    outlineOffset: "-2px",
  },
  savedTab: {
    minWidth: "58px",
  },
  fixed: {
    flexShrink: 0,
  },
  iconTab: {
    flexShrink: 0,
    paddingInline: "6px",
  },
  activeTab: {
    backgroundColor: {
      default: tokens.colorSurfaceElevated,
      ":hover:not(:disabled)": tokens.colorSurfaceElevated,
    },
    boxShadow: tokens.shadowNode,
    color: {
      default: tokens.colorTextEmphasis,
      ":hover:not(:disabled)": tokens.colorTextEmphasis,
    },
    flexShrink: 0.6,
  },
  /* Lifted composite segment holding the active View label + inline controls. */
  activeSegment: {
    display: "inline-flex",
    alignItems: "center",
    height: "24px",
    minHeight: { default: "unset", [breakpoints.coarse]: "36px" },
    minWidth: 0,
    flexShrink: 0.6,
    boxSizing: "border-box",
    paddingInlineEnd: "2px",
    borderRadius: tokens.radiusMd,
    backgroundColor: tokens.colorSurfaceElevated,
    boxShadow: tokens.shadowNode,
    color: tokens.colorTextEmphasis,
  },
  activeSegmentDraft: {
    flexShrink: 0,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: tokens.colorBorderStrong,
  },
  tabInSegment: {
    paddingInlineEnd: "4px",
    backgroundColor: {
      default: "transparent",
      ":hover:not(:disabled)": "transparent",
    },
    color: {
      default: "inherit",
      ":hover:not(:disabled)": "inherit",
    },
  },
  draftText: {
    fontStyle: "italic",
  },
  segmentAction: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    width: "20px",
    height: "20px",
    padding: 0,
    borderWidth: 0,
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
    cursor: {
      default: "pointer",
      ":disabled": "not-allowed",
    },
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
    outlineOffset: "-1px",
  },
  title: {
    maxWidth: "160px",
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
    minWidth: 0,
  },
  dot: {
    flexShrink: 0,
    width: "6px",
    height: "6px",
    borderRadius: "50%",
    backgroundColor: tokens.colorAccent,
  },
  positioner: {
    zIndex: layers.popups,
  },
  panel: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    padding: tokens.space2,
    boxSizing: "border-box",
    width: "300px",
    maxWidth: "var(--available-width)",
    maxHeight: "min(400px, var(--available-height))",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    borderRadius: tokens.radiusLg,
    boxShadow: tokens.shadowNodeRaised,
    backgroundColor: tokens.colorSurfaceElevated,
    color: tokens.colorText,
    fontSize: tokens.fontSizeSm,
    outline: "none",
  },
  list: {
    overflowY: "auto",
    minHeight: 0,
    overscrollBehavior: "contain",
    scrollbarWidth: "thin",
  },
  rowButton: {
    width: "100%",
    justifyContent: "flex-start",
    textAlign: "start",
    minHeight: "34px",
    gap: tokens.space2,
  },
  rowLabel: {
    flex: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  empty: {
    padding: tokens.space3,
    color: tokens.colorMuted,
  },
  dirtyBannerWrap: {
    position: "absolute",
    top: "100%",
    insetInline: 0,
    zIndex: layers.frame,
  },
  dirtyBanner: {
    alignItems: "center",
  },
  dirtyActions: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: tokens.space1,
  },
});
