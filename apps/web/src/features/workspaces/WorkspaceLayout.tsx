"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import Link from "next/link";
import { useParams, usePathname } from "next/navigation";

import { ThresholdStatus } from "@/components/threshold-status";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { useAuthSession } from "@/features/auth/AuthSessionBoundary";
import { useWorkspaces } from "@/hooks/use-api";
import type { Workspace } from "@/lib/api";
import { ApiError } from "@/lib/api/client";
import { t } from "@/lib/i18n";
import { layers } from "@/lib/stylex/layers.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { AppHeader } from "./AppHeader";
import { WorkspaceActivityBar } from "./WorkspaceActivityBar";
import { FeedbackControl } from "./FeedbackControl";
import { SettingsOverlay } from "./settings-overlay/SettingsOverlay";
import { useSettingsRouteActions } from "./settings-overlay/use-settings-route";
import { useWorkspaceCommands } from "./workspace-commands";
import {
  WorkspaceContextScope,
  isProjectFrameRoute,
  workspaceFramePageLabel,
  workspaceRouteAccessState,
} from "./workspace-context";
import { railStyles } from "./workspace-rail.stylex";

export {
  WorkspaceContextScope,
  isProjectFrameRoute,
  resolveSelectedWorkspace,
  sessionDisplayName,
  sessionInitials,
  useOptionalWorkspaceContext,
  useWorkspaceContext,
  workspaceCanManageMembers,
  workspaceDisplayName,
  workspaceFramePageLabel,
  workspaceRouteAccessState,
  workspaceRouteGraphId,
  workspaceSelectorLabel,
  type WorkspaceContextValue,
  type WorkspaceRouteAccessState,
} from "./workspace-context";
export { WorkspaceRail } from "./WorkspaceRail";

const s = stylex.create({
  refreshNotice: {
    position: "fixed",
    bottom: tokens.space4,
    insetInlineEnd: tokens.space4,
    maxWidth: "calc(100vw - 32px)",
    zIndex: layers.notices,
    boxShadow: tokens.shadowNodeRaised,
  },
  skeletonBar: {
    height: "28px",
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.colorSurfaceSunken,
  },
  skeletonShort: { width: "60%" },
});

/**
 * Marks `<html>` with `data-frame` ("project" while a Project is open,
 * "workspace" on the Workspace pages), so the frame's CSS
 * (`--grafy-rail-width` 64, 0 on compact) applies before paint.
 */
function useFrameMark(projectFrame: boolean): void {
  React.useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.frame = projectFrame ? "project" : "workspace";
    return () => {
      delete root.dataset.frame;
    };
  }, [projectFrame]);
}

/** The rail's outline while the Workspace loads (W1 loading state). */
function SkeletonRail() {
  return (
    <aside aria-hidden="true" {...stylex.props(railStyles.rail)}>
      <div {...stylex.props(s.skeletonBar, s.skeletonShort)} />
      <div {...stylex.props(s.skeletonBar)} />
      <div {...stylex.props(s.skeletonBar)} />
    </aside>
  );
}

/** W8: the route's status screens. Each leads to `/`, not the `/graphs` redirect. */
function WorkspaceRouteStatus({
  title,
  loading = false,
  onRetry,
}: {
  title: string;
  loading?: boolean;
  onRetry?: () => void;
}) {
  return (
    <>
      {loading ? <SkeletonRail /> : null}
      <ThresholdStatus
        title={title}
        detail=""
        loading={loading}
        action={
          loading ? undefined : (
            <>
              {onRetry ? (
                <Button variant="secondary" size="md" onClick={onRetry}>
                  {t("workspace.status.tryAgain")}
                </Button>
              ) : null}
              <Link href="/">{t("workspace.status.goHome")}</Link>
            </>
          )
        }
      />
    </>
  );
}

/**
 * Every `/workspaces/{slug}/…` screen: the Workspace context, the Settings
 * overlay over whatever is mounted (the Workbench is never unmounted by it,
 * R4), and, on Workspace pages, the breadcrumb bar along the top and the
 * Project frame's activity bar down the start edge (none on compact).
 * Inside a Project the Project frame draws its own chrome (ADR 0026).
 */
export default function WorkspaceLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { workspaceSlug } = useParams<{ workspaceSlug: string }>();
  const pathname = usePathname() ?? "";
  const projectFrame = isProjectFrameRoute(pathname);
  useFrameMark(projectFrame);
  const { session, logout } = useAuthSession();
  const { data, error, mutate, isValidating } = useWorkspaces(session.user_id);
  const settings = useSettingsRouteActions();
  const [previouslyResolvedWorkspace, setPreviouslyResolvedWorkspace] =
    React.useState<Pick<Workspace, "slug" | "id"> | undefined>(undefined);

  const workspace = data?.find((candidate) => candidate.slug === workspaceSlug);
  if (
    workspace &&
    (previouslyResolvedWorkspace?.slug !== workspace.slug ||
      previouslyResolvedWorkspace.id !== workspace.id)
  ) {
    setPreviouslyResolvedWorkspace({ slug: workspace.slug, id: workspace.id });
  }
  const routeAccessState = workspaceRouteAccessState(
    workspaceSlug,
    workspace,
    previouslyResolvedWorkspace,
  );
  // SWR keeps the last data after a failure. A later network error must
  // never revive a cached membership after an explicit denial.
  const status = error instanceof ApiError ? error.status : undefined;
  const [denied, setDenied] = React.useState(false);
  const accessLost =
    Boolean(error) &&
    (denied || status === 401 || status === 403 || status === 404);
  if (accessLost !== denied) setDenied(accessLost);
  useWorkspaceCommands({
    enabled: Boolean(workspace) && !accessLost && !projectFrame,
    toggleSettings: settings.toggle,
  });

  if (error && (!workspace || accessLost)) {
    return (
      <WorkspaceRouteStatus
        title={
          status === 404
            ? t("workspace.status.notFound")
            : accessLost
              ? t("workspace.status.removed")
              : t("workspace.status.unavailable")
        }
        onRetry={() => void mutate()}
      />
    );
  }
  if (!data) {
    return (
      <WorkspaceRouteStatus title={t("workspace.status.loading")} loading />
    );
  }

  if (!workspace) {
    return (
      <WorkspaceRouteStatus
        title={
          routeAccessState === "revoked"
            ? t("workspace.status.removed")
            : t("workspace.status.notFound")
        }
      />
    );
  }

  return (
    <WorkspaceContextScope
      key={`${session.user_id}:${workspace.id}`}
      value={{
        workspace,
        workspaces: data,
        refreshWorkspaces: () => mutate(),
      }}
    >
      {projectFrame ? (
        children
      ) : (
        <div className={stylex.props(railStyles.frame).className}>
          <AppHeader
            workspaces={data}
            activeSlug={workspace.slug}
            session={session}
            onLogout={logout}
            onOpenSettings={settings.open}
            pageLabel={workspaceFramePageLabel(pathname)}
          />
          <WorkspaceActivityBar
            session={session}
            onLogout={logout}
            onOpenSettings={settings.open}
          />
          <div className={stylex.props(railStyles.frameMain).className}>
            {children}
          </div>
          <FeedbackControl workspaceId={workspace.id} />
        </div>
      )}
      <React.Suspense fallback={null}>
        <SettingsOverlay />
      </React.Suspense>
      {error ? (
        <Notice
          tone="warning"
          xstyle={s.refreshNotice}
          action={
            <Button
              size="xs"
              variant="secondary"
              disabled={isValidating}
              onClick={() => void mutate()}
            >
              {t("workspace.status.tryAgain")}
            </Button>
          }
        >
          {t("workspace.status.refreshFailed")}
        </Notice>
      ) : null}
    </WorkspaceContextScope>
  );
}
