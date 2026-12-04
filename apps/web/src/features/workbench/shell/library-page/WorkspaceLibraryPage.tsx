"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import {
  useWorkspaceContext,
  workspaceSelectorLabel,
} from "@/features/workspaces/WorkspaceLayout";
import { t } from "@/lib/i18n";
import { breakpoints } from "@/lib/stylex/breakpoints.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { LibraryPanel } from "../../artifacts/side-panel/LibraryPanel";

/** The phone tab bar's height above the safe area (W1, `AppTabBar`). */
const TAB_BAR = "calc(56px + env(safe-area-inset-bottom))";

const s = stylex.create({
  root: {
    boxSizing: "border-box",
    height: {
      default: "100svh",
      [breakpoints.compact]: `calc(100svh - var(--grafy-mobile-header-height) - env(safe-area-inset-top) - ${TAB_BAR})`,
    },
    marginTop: {
      default: "0",
      [breakpoints.compact]:
        "calc(var(--grafy-mobile-header-height) + env(safe-area-inset-top))",
    },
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
  content: {
    boxSizing: "border-box",
    flex: 1,
    minHeight: 0,
    width: "100%",
    maxWidth: "1200px",
    marginInline: "auto",
    display: "flex",
    flexDirection: "column",
    paddingInline: {
      default: "32px",
      "@media (max-width: 1100px)": "24px",
      [breakpoints.compact]: "0",
    },
    paddingBottom: { default: "24px", [breakpoints.compact]: "0" },
  },
  header: {
    minHeight: { default: "72px", [breakpoints.compact]: "48px" },
    display: "flex",
    alignItems: "baseline",
    flexWrap: "wrap",
    columnGap: tokens.space3,
    paddingBlock: tokens.space3,
    paddingInline: { default: 0, [breakpoints.compact]: "16px" },
  },
  title: {
    margin: 0,
    color: tokens.colorTextEmphasis,
    fontSize: { default: "20px", [breakpoints.compact]: "24px" },
    fontWeight: 600,
    letterSpacing: "-0.01em",
  },
  description: {
    margin: 0,
    paddingInlineStart: "4px",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeSm,
  },
  surface: {
    flex: 1,
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
    borderWidth: { default: "1px", [breakpoints.compact]: 0 },
    borderTopWidth: "1px",
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    borderRadius: { default: tokens.radiusLg, [breakpoints.compact]: 0 },
    backgroundColor: tokens.colorSurface,
    overflow: "hidden",
  },
});

/**
 * The Library page (W5): the Workspace Library outside any Project, for
 * Loop 1 (upload, file, name, find). The folder tree and the file list are
 * the Files panel's own `LibraryPanel`, in page mode: the selected file's tile
 * sits beside the list on wide screens and opens as a sheet on compact.
 * Folder and upload actions need `edit_project`; a viewer browses and
 * downloads.
 */
export function WorkspaceLibraryPage() {
  const { workspace } = useWorkspaceContext();
  const workspaceName = workspaceSelectorLabel(workspace);
  const canEdit = workspace.capabilities.includes("edit_project");

  React.useEffect(() => {
    document.title = t("library.documentTitle", { workspace: workspaceName });
  }, [workspaceName]);

  return (
    <div {...stylex.props(s.root)}>
      <div {...stylex.props(s.content)}>
        <header {...stylex.props(s.header)}>
          <h1 {...stylex.props(s.title)}>{t("library.title")}</h1>
        </header>
        <section aria-label={t("library.title")} {...stylex.props(s.surface)}>
          <LibraryPanel
            workspaceId={workspace.id}
            canEdit={canEdit}
            layout="page"
            headerStart={
              <p {...stylex.props(s.description)}>
                {t("library.description", { workspace: workspaceName })}
              </p>
            }
          />
        </section>
      </div>
    </div>
  );
}
