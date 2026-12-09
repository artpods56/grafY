import * as stylex from "@stylexjs/stylex";

import { breakpoints } from "@/lib/stylex/breakpoints.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

/** The home indicator's inset on a phone (0 elsewhere). */
const SAFE_BOTTOM = "env(safe-area-inset-bottom)";

/**
 * The Feedback reports page in the Workspace frame: content max 960 centred
 * under the bar, beside the activity bar's rail (0 on compact, which has
 * none), mirroring the Projects page's scaffold.
 */
export const feedbackReportsStyles = stylex.create({
  root: {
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
    backgroundColor: tokens.colorBg,
    color: tokens.colorText,
    // Beside the activity bar; 0 on compact, which has none.
    paddingLeft: {
      default: "var(--grafy-rail-width)",
      [breakpoints.compact]: "0",
    },
  },
  content: {
    boxSizing: "border-box",
    width: "100%",
    maxWidth: "1024px",
    marginInline: "auto",
    paddingInline: {
      default: "32px",
      "@media (max-width: 1100px)": "24px",
      [breakpoints.compact]: "16px",
    },
    paddingTop: { default: "0", [breakpoints.compact]: "12px" },
    paddingBottom: {
      default: "48px",
      [breakpoints.compact]: `calc(${SAFE_BOTTOM} + 80px)`,
    },
    display: "flex",
    flexDirection: "column",
    gap: tokens.space4,
  },
  header: {
    minHeight: { default: "72px", [breakpoints.compact]: "48px" },
    display: "flex",
    flexWrap: { default: "nowrap", [breakpoints.compact]: "wrap" },
    paddingBottom: { default: 0, [breakpoints.compact]: tokens.space2 },
    alignItems: "center",
    gap: tokens.space3,
  },
  title: {
    flex: 1,
    minWidth: 0,
    margin: 0,
    color: tokens.colorTextEmphasis,
    fontSize: { default: "20px", [breakpoints.compact]: "24px" },
    fontWeight: 600,
    letterSpacing: "-0.01em",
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
});
