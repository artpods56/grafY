"use client";

import type { ReactNode } from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronRight, RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { breakpoints } from "@/lib/stylex/breakpoints.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

import type { ProjectViewStatus } from "../project-views";
import { layoutStyles } from "../layout/layout.styles";

interface UseViewFrameProps {
  readonly projectName: string;
  readonly title?: string;
  readonly status: ProjectViewStatus;
  readonly disconnected: boolean;
  readonly onRetry: () => void;
  readonly onEdit?: () => void;
  readonly children: ReactNode;
}

/** A shared link has no canvas fallback, even while the owning graph loads. */
export function UseViewFrame({
  projectName,
  title,
  status,
  disconnected,
  onRetry,
  onEdit,
  children,
}: UseViewFrameProps) {
  const ready = status === "ready";
  return (
    <main data-view-mode="use" {...stylex.props(layoutStyles.shell, s.frame)}>
      <header {...stylex.props(s.bar)}>
        {projectName && (
          <span {...stylex.props(s.project)}>
            <span {...stylex.props(s.label)}>{projectName}</span>
            <ChevronRight size={14} aria-hidden="true" />
          </span>
        )}
        <h1 {...stylex.props(s.title, s.label)}>
          {title || t("mode.views.label")}
        </h1>
        {ready && onEdit && (
          <Button variant="ghost" size="sm" onClick={onEdit}>
            {t("mode.views.edit")}
          </Button>
        )}
      </header>
      {disconnected && (
        <div role="status" {...stylex.props(s.status)}>
          {t("mode.views.disconnected")}
          <Button size="sm" variant="ghost" onClick={onRetry}>
            <RefreshCw size={13} aria-hidden="true" />
            {t("mode.views.retry")}
          </Button>
        </div>
      )}
      {ready ? (
        children
      ) : status === "pending" ? (
        <ViewLoading />
      ) : (
        <ViewUnavailable ambiguous={status === "ambiguous"} />
      )}
    </main>
  );
}

export function ViewLoading() {
  return (
    <div role="status" aria-busy="true" {...stylex.props(s.empty)}>
      {t("mode.views.loading")}
    </div>
  );
}

export function ViewUnavailable({
  ambiguous = false,
}: {
  readonly ambiguous?: boolean;
}) {
  return (
    <div data-use-unavailable="" role="status" {...stylex.props(s.empty)}>
      {ambiguous ? t("mode.views.ambiguous") : t("mode.views.missing")}
    </div>
  );
}

export function NewSourceDataNotice() {
  return (
    <div data-new-source-data="" role="status" {...stylex.props(s.status)}>
      {t("mode.views.newSources")}
    </div>
  );
}

const s = stylex.create({
  frame: {
    display: "flex",
    flexDirection: "column",
    paddingTop: "env(safe-area-inset-top, 0px)",
    boxSizing: "border-box",
  },
  bar: {
    flexShrink: 0,
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    paddingInline: tokens.space4,
    minHeight: "var(--grafy-project-bar-height, 48px)",
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorBorder,
  },
  project: {
    display: { default: "flex", [breakpoints.compact]: "none" },
    alignItems: "center",
    gap: tokens.space2,
    maxWidth: "40%",
    minWidth: 0,
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeMd,
  },
  label: {
    minWidth: 0,
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
  },
  title: {
    flexGrow: 1,
    margin: 0,
    fontWeight: 600,
    fontSize: tokens.fontSizeBase,
  },
  status: {
    flexShrink: 0,
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    paddingInline: tokens.space4,
    paddingBlock: tokens.space2,
    fontSize: tokens.fontSizeMd,
    backgroundColor: tokens.colorWarningSoft,
  },
  empty: {
    display: "grid",
    placeItems: "center",
    flexGrow: 1,
    textAlign: "center",
    fontSize: tokens.fontSizeBase,
    padding: tokens.space5,
    color: tokens.colorMuted,
  },
});
