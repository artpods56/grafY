import * as stylex from "@stylexjs/stylex";

import { tokens } from "@/lib/stylex/tokens.stylex";

const MONO =
  "var(--font-geist-mono), ui-monospace, SFMono-Regular, Menlo, monospace";

/**
 * The Settings overlay's section bodies (W6): headings, rows and forms. The
 * overlay's frame and nav live in `settings-overlay/`.
 */
export const workspaceSettingsStyles = stylex.create({
  /** One section's body inside the Settings overlay's content pane. */
  section: {
    paddingBottom: "16px",
  },
  sectionHeading: {
    display: "flex",
    alignItems: "start",
    justifyContent: "space-between",
    gap: "20px",
    marginBottom: "18px",
  },
  headingIcon: {
    flex: "0 0 auto",
    color: tokens.colorSubtle,
    marginTop: "2px",
  },
  headingTitle: {
    textWrap: "balance",
    margin: 0,
    color: tokens.colorTextEmphasis,
    fontSize: "16px",
    fontWeight: 600,
    letterSpacing: "-0.01em",
  },
  headingText: {
    textWrap: "pretty",
    margin: 0,
    marginTop: "4px",
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeMd,
    lineHeight: 1.5,
  },
  muted: {
    margin: 0,
    marginTop: "6px",
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeMd,
    lineHeight: 1.5,
  },

  details: {
    display: "grid",
    margin: 0,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    borderRadius: tokens.radiusLg,
    overflow: "hidden",
  },
  detailsRow: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr) auto",
      "@media (max-width: 620px)": "minmax(0, 1fr)",
    },
    alignItems: "center",
    gap: "8px 24px",
    padding: "14px 16px",
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: {
      default: tokens.colorDivider,
      ":first-child": "transparent",
    },
    backgroundColor: tokens.colorSurface,
  },
  detailsLabelGroup: {
    display: "grid",
    gap: "2px",
    minWidth: 0,
  },
  detailsTerm: {
    color: tokens.colorTextEmphasis,
    fontSize: tokens.fontSizeMd,
    fontWeight: 550,
  },
  detailsHint: {
    margin: 0,
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeSm,
    lineHeight: 1.45,
  },
  detailsValue: {
    margin: 0,
    color: tokens.colorTextEmphasis,
    fontSize: tokens.fontSizeMd,
    fontWeight: 500,
    textTransform: "capitalize",
  },
  detailsBadge: {
    display: "inline-flex",
    alignItems: "center",
    height: "24px",
    paddingInline: "10px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: tokens.colorDivider,
    borderRadius: "9999px",
    backgroundColor: tokens.colorSurfaceRaised,
    color: tokens.colorText,
    fontSize: tokens.fontSizeSm,
    fontWeight: 500,
    textTransform: "capitalize",
  },

  sectionActionCard: {
    display: "flex",
    alignItems: {
      default: "center",
      "@media (max-width: 620px)": "stretch",
    },
    justifyContent: "space-between",
    flexDirection: {
      default: "row",
      "@media (max-width: 620px)": "column",
    },
    gap: "16px 24px",
    padding: "16px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    borderRadius: tokens.radiusLg,
    backgroundColor: tokens.colorSurface,
  },
  sectionActionCopy: {
    display: "grid",
    gap: "2px",
    minWidth: 0,
  },
  sectionActionTitle: {
    color: tokens.colorTextEmphasis,
    fontSize: tokens.fontSizeMd,
    fontWeight: 550,
  },
  sectionActionText: {
    margin: 0,
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeSm,
    lineHeight: 1.5,
  },
  /** The section action's own button: full width on a phone. Pass as `xstyle`. */
  action: {
    width: {
      default: "unset",
      "@media (max-width: 620px)": "100%",
    },
  },

  tokenFormCard: {
    padding: "16px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    borderRadius: tokens.radiusLg,
    backgroundColor: tokens.colorBg,
  },
  tokenForm: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(180px, 1fr) minmax(150px, 0.8fr) 128px auto",
      "@media (max-width: 860px)": "1fr 132px",
      "@media (max-width: 620px)": "1fr",
    },
    alignItems: "end",
    gap: "10px",
  },
  tokenFormButton: {
    width: {
      default: "unset",
      "@media (max-width: 860px)": "100%",
    },
  },
  /** The slot a token Notice sits in; a Notice brings no outer margin. */
  tokenMessage: {
    marginBlock: "12px",
  },
  promptCard: {
    gridTemplateColumns: "minmax(0, 1fr)",
    display: "grid",
    justifyItems: "start",
    gap: "12px",
    marginBottom: "24px",
    padding: "14px 16px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    borderRadius: tokens.radiusLg,
    backgroundColor: tokens.colorSurface,
  },
  stepsLead: {
    marginBottom: "12px",
  },
  steps: {
    display: "grid",
    gap: "20px",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  step: {
    display: "grid",
    gap: "8px",
    minWidth: 0,
  },
  stepTitle: {
    margin: 0,
    color: tokens.colorTextEmphasis,
    fontSize: tokens.fontSizeMd,
    fontWeight: 600,
  },
  stepAction: {
    display: "flex",
  },
  codeBlock: {
    position: "relative",
    minWidth: 0,
  },
  codeBlockText: {
    maxWidth: "100%",
    margin: 0,
    paddingBlock: "10px",
    paddingInlineStart: "12px",
    paddingInlineEnd: "48px",
    overflowX: "auto",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: tokens.colorDivider,
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.colorSurfaceRaised,
    color: tokens.colorTextEmphasis,
    fontFamily: MONO,
    fontSize: tokens.fontSizeSm,
    lineHeight: 1.5,
  },
  codeBlockCopy: {
    position: "absolute",
    top: "6px",
    insetInlineEnd: "6px",
  },
  tokenSecret: {
    display: "block",
    minWidth: 0,
    overflowWrap: "anywhere",
    marginTop: "8px",
    padding: "9px 10px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: `color-mix(in oklab, ${tokens.colorSuccess} 32%, transparent)`,
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.colorSurface,
    color: tokens.colorTextEmphasis,
    fontFamily: MONO,
    fontSize: tokens.fontSizeSm,
    userSelect: "all",
  },
  tokenList: {
    display: "grid",
    marginTop: "16px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    borderRadius: tokens.radiusLg,
    overflow: "hidden",
  },
  tokenRow: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(180px, 0.85fr) minmax(220px, 1.15fr) 34px",
      "@media (max-width: 860px)": "minmax(0, 1fr) 34px",
    },
    alignItems: "center",
    gap: "14px 18px",
    minHeight: "62px",
    padding: "12px 16px",
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: {
      default: tokens.colorDivider,
      ":first-child": "transparent",
    },
    backgroundColor: tokens.colorSurface,
  },
  tokenRowMain: {
    minWidth: 0,
    display: "grid",
    gap: "4px",
  },
  tokenRowMainLine: {
    minWidth: 0,
    display: "flex",
    alignItems: "center",
    gap: "8px",
  },
  tokenRowLabel: {
    minWidth: 0,
    overflow: "hidden",
    color: tokens.colorTextEmphasis,
    fontSize: tokens.fontSizeMd,
    fontWeight: 550,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  tokenRowPrefix: {
    color: tokens.colorSubtle,
    fontFamily: MONO,
    fontSize: tokens.fontSizeXs,
  },
  tokenStatus: {
    padding: "2px 6px",
    borderRadius: "4px",
    backgroundColor: {
      default: tokens.colorSurfaceRaised,
      ":is([data-state='active'])": `color-mix(in oklab, ${tokens.colorSuccess} 14%, transparent)`,
    },
    color: {
      default: tokens.colorMuted,
      ":is([data-state='active'])": tokens.colorSuccess,
    },
    fontSize: "10px",
    fontWeight: 600,
    textTransform: "uppercase",
  },
  tokenMeta: {
    minWidth: 0,
    display: "grid",
    gap: "4px",
    color: tokens.colorSubtle,
    fontSize: tokens.fontSizeXs,
    gridColumn: {
      default: "auto",
      "@media (max-width: 860px)": "1",
    },
    gridRow: {
      default: "auto",
      "@media (max-width: 860px)": "2",
    },
  },
  tokenMetaWhen: {
    display: "flex",
    alignItems: "center",
    gap: "5px",
  },
  /** The token row's revoke button: spans both rows from the 860px breakpoint down. */
  tokenRowAction: {
    gridColumn: {
      default: "auto",
      "@media (max-width: 860px)": "2",
    },
    gridRow: {
      default: "auto",
      "@media (max-width: 860px)": "1 / span 2",
    },
  },
  tokenEmpty: {
    margin: 0,
    padding: "16px",
    backgroundColor: tokens.colorSurface,
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeSm,
  },
});
