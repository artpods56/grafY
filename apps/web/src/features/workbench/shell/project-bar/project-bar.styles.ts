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
  /* Run lands here in slice 08: 44 tall, at least 88 wide. */
  runSlot: {
    flexShrink: 0,
    display: "flex",
    alignItems: "center",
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
  /** The Workspace crumb shows from 1280px (§3.4). */
  crumb: {
    display: { default: "none", [breakpoints.roomy]: "inline-flex" },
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
  /*
   * The breadcrumbs reach at least to the side panel's edge, and the
   * Canvas | Review switch ends there (4px short of it, inside the panel's
   * column). The bar's 8px start padding plus this width lands on that edge;
   * longer crumbs push the switch right instead of overlapping it.
   */
  crumbs: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space1,
    minWidth:
      "calc(var(--grafy-rail-width, 0px) + var(--grafy-side-panel-width, 0px) - 12px)",
    transitionProperty: "min-width",
    transitionDuration: "var(--grafy-side-panel-duration, 0ms)",
    transitionTimingFunction: "var(--grafy-side-panel-ease, ease)",
  },
  modeSlot: {
    display: "flex",
    marginInlineStart: "auto",
    paddingInlineStart: tokens.space2,
  },
  spacer: {
    flex: 1,
    minWidth: tokens.space2,
  },
  sync: {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    flexShrink: 0,
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
    whiteSpace: "nowrap",
  },
  dot: {
    width: "7px",
    height: "7px",
    borderRadius: "50%",
    flexShrink: 0,
  },
  dotSaved: { backgroundColor: tokens.colorSuccess },
  dotPending: {
    backgroundColor: "transparent",
    borderWidth: 1.5,
    borderStyle: "solid",
    borderColor: tokens.colorMuted,
  },
  dotWarning: { backgroundColor: tokens.colorWarning },
  dotQuiet: { backgroundColor: tokens.colorSubtle },
  avatars: {
    display: "inline-flex",
    alignItems: "center",
    flexShrink: 0,
    paddingInlineStart: tokens.space2,
  },
  avatar: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "24px",
    height: "24px",
    marginInlineStart: "-4px",
    borderRadius: "50%",
    borderWidth: 2,
    borderStyle: "solid",
    borderColor: tokens.colorSurface,
    color: "white",
    fontSize: "10px",
    fontWeight: 600,
    lineHeight: 1,
  },
  avatarMore: {
    backgroundColor: tokens.colorSurfaceMuted,
    color: tokens.colorText,
  },
  menuNote: {
    paddingInline: tokens.space3,
    paddingBlock: tokens.space1,
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
    maxWidth: "280px",
  },
});

/** The views in the project bar (`ViewBar`): Canvas and saved views as tabs. */
export const viewBarStyles = stylex.create({
  row: { display: "flex", alignItems: "center", gap: tokens.space1 },
  /* The same recessed well the segmented switch draws, so the bar does not
   * jump when the first view is saved. */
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
  segment: {
    display: "inline-flex",
    alignItems: "center",
    minWidth: 0,
    borderRadius: tokens.radiusMd,
  },
  tab: {
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    height: "24px",
    minWidth: 0,
    boxSizing: "border-box",
    paddingInline: "10px",
    borderWidth: 0,
    borderRadius: tokens.radiusMd,
    backgroundColor: {
      default: "transparent",
      ":hover": tokens.colorHover,
    },
    color: {
      default: tokens.colorMuted,
      ":hover": tokens.colorText,
    },
    fontFamily: "inherit",
    fontSize: tokens.fontSizeXs,
    fontWeight: 600,
    whiteSpace: "nowrap",
    cursor: "pointer",
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
    outlineOffset: "-2px",
  },
  /* Inside a lifted segment the tab keeps the segment's background. */
  tabInSegment: {
    backgroundColor: "transparent",
    color: "inherit",
  },
  on: {
    backgroundColor: {
      default: tokens.colorSurfaceElevated,
      ":hover": tokens.colorSurfaceElevated,
    },
    boxShadow: tokens.shadowNode,
    color: {
      default: tokens.colorTextEmphasis,
      ":hover": tokens.colorTextEmphasis,
    },
  },
  caret: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "20px",
    height: "24px",
    padding: 0,
    marginInlineStart: "-6px",
    borderWidth: 0,
    borderRadius: tokens.radiusMd,
    backgroundColor: {
      default: "transparent",
      ":hover": tokens.colorHover,
    },
    color: "inherit",
    cursor: "pointer",
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
    outlineOffset: "-2px",
  },
  icon: { paddingInline: "6px" },
  truncate: {
    maxWidth: "160px",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  dirty: {
    width: "6px",
    height: "6px",
    flexShrink: 0,
    borderRadius: "50%",
    backgroundColor: tokens.colorAccent,
  },
});
