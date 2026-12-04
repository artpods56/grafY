import * as stylex from "@stylexjs/stylex";

import { breakpoints } from "@/lib/stylex/breakpoints.stylex";
import { layers } from "@/lib/stylex/layers.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

/** The project bar (§4 F1, §3.4): 48px over the canvas. */
export const projectBarStyles = stylex.create({
  bar: {
    position: "absolute",
    // The Workspace rail's phone header floats over the top edge at 620px
    // until the compact frame replaces both (slice 07).
    top: {
      default: 0,
      "@media (max-width: 620px)":
        "calc(var(--grafy-mobile-header-height, 56px) + env(safe-area-inset-top, 0px))",
    },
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
  home: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    width: "40px",
    height: "32px",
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
  trigger: {
    display: "inline-flex",
    alignItems: "center",
    gap: tokens.space1,
    minWidth: 0,
    height: "32px",
    paddingInline: tokens.space2,
    margin: 0,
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
  nameField: {
    width: "min(320px, 40vw)",
  },
  truncate: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    maxWidth: "200px",
  },
  menuCaret: {
    flexShrink: 0,
    color: tokens.colorMuted,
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
