import * as stylex from "@stylexjs/stylex";

import { breakpoints } from "@/lib/stylex/breakpoints.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

/**
 * The page frame `/admin/feedback` and the no-Workspace `/workspaces` fallback
 * share (top bar, main column). The Teams list's own rules moved to
 * `features/workspaces/settings-overlay/TeamsSection.tsx`.
 */
export const workspacesPageStyles = stylex.create({
  directory: {
    height: {
      default: "100svh",
      [breakpoints.compact]:
        "calc(100svh - var(--grafy-mobile-header-height) - env(safe-area-inset-top))",
    },
    marginTop: {
      default: "0",
      [breakpoints.compact]:
        "calc(var(--grafy-mobile-header-height) + env(safe-area-inset-top))",
    },
    overflow: "auto",
    display: "flex",
    flexDirection: "column",
    backgroundColor: tokens.colorBg,
    color: tokens.colorText,
    paddingLeft: {
      default: "var(--grafy-rail-width, 220px)",
      "@media (max-width: 860px)": "var(--grafy-rail-width, 64px)",
      [breakpoints.compact]: "0",
    },
    transitionProperty: "padding-left",
    transitionDuration: "var(--grafy-rail-transition, 180ms)",
    transitionTimingFunction: "ease",
  },
  topBar: {
    position: {
      default: "sticky",
      "@media (max-width: 620px)": "static",
    },
    top: 0,
    zIndex: 10,
    flexShrink: 0,
    minHeight: "56px",
    display: "flex",
    alignItems: "center",
    backgroundColor: tokens.colorSurface,
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorBorder,
  },
  topBarInner: {
    marginInline: "auto",
    width: "100%",
    maxWidth: "1120px",
    minHeight: "36px",
    padding: {
      default: "10px 32px",
      "@media (max-width: 860px)": "10px 20px",
      "@media (max-width: 620px)": "12px 16px",
    },
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: {
      default: "nowrap",
      "@media (max-width: 720px)": "wrap",
    },
    gap: "12px 20px",
  },
  topBarTitleGroup: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    flexShrink: 0,
    minWidth: 0,
  },
  headerTitle: {
    margin: 0,
    color: tokens.colorTextEmphasis,
    fontSize: "16px",
    fontWeight: 600,
    letterSpacing: "-0.01em",
    lineHeight: 1.3,
  },
  badge: {
    display: "inline-flex",
    alignItems: "center",
    height: "22px",
    paddingInline: "9px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: tokens.colorDivider,
    borderRadius: "9999px",
    backgroundColor: tokens.colorSurfaceRaised,
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeSm,
    fontWeight: 500,
    whiteSpace: "nowrap",
  },
  main: {
    marginInline: "auto",
    width: "100%",
    maxWidth: "1120px",
    flex: "1 0 auto",
    display: "grid",
    alignContent: "start",
    gap: "20px",
    padding: {
      default: "24px 32px 56px",
      "@media (max-width: 860px)": "20px 20px 44px",
      "@media (max-width: 620px)":
        "16px calc(16px + env(safe-area-inset-right)) calc(36px + env(safe-area-inset-bottom)) calc(16px + env(safe-area-inset-left))",
    },
  },
});
