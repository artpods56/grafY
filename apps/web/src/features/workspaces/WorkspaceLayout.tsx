"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import Link from "next/link";
import { useParams, usePathname } from "next/navigation";

import { ThresholdStatus } from "@/components/threshold-status";
import { Button } from "@/components/ui/button";
import { useAuthSession } from "@/features/auth/AuthSessionBoundary";
import { useWorkspaces } from "@/hooks/use-api";
import type { Workspace } from "@/lib/api";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { AppHeader } from "./AppHeader";
import { AppTabBar } from "./AppTabBar";
import { FeedbackControl } from "./FeedbackControl";
import { SettingsOverlay } from "./settings-overlay/SettingsOverlay";
import { useSettingsRouteActions } from "./settings-overlay/use-settings-route";
import { useWorkspaceCommands } from "./workspace-commands";
import {
  WorkspaceContextScope,
  isProjectFrameRoute,
  workspaceRouteAccessState,
} from "./workspace-context";
import { railStyles } from "./workspace-rail.stylex";
import { WorkspaceRail } from "./WorkspaceRail";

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
  workspaceRouteAccessState,
  workspaceRouteGraphId,
  workspaceSelectorLabel,
  type WorkspaceContextValue,
  type WorkspaceRouteAccessState,
} from "./workspace-context";
export { WorkspaceRail } from "./WorkspaceRail";

const s = stylex.create({
  skeletonBar: {
    height: "28px",
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.colorSurfaceSunken,
  },
  skeletonShort: { width: "60%" },
});

/**
 * Marks `<html>` with `data-frame="project"` while a Project is open, so the
 * frame's CSS (`--grafy-rail-width` 64, 0 on compact) applies before paint.
 */
function useProjectFrameMark(projectFrame: boolean): void {
  React.useLayoutEffect(() => {
    if (!projectFrame) return;
    const root = document.documentElement;
    root.dataset.frame = "project";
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
 * R4), and, on Workspace pages, the rail, or the app header on compact (≤ 720 wide or ≤ 500 tall).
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
  useProjectFrameMark(projectFrame);
  const { session, logout } = useAuthSession();
  const { data, error, mutate } = useWorkspaces(session.user_id);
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
  useWorkspaceCommands({
    enabled: Boolean(workspace) && !projectFrame,
    toggleSettings: settings.toggle,
  });

  if (error) {
    return (
      <WorkspaceRouteStatus
        title={t("workspace.status.unavailable")}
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
          />
          <WorkspaceRail
            workspaces={data}
            activeSlug={workspace.slug}
            session={session}
            onLogout={logout}
            onOpenSettings={settings.open}
          />
          <div className={stylex.props(railStyles.frameMain).className}>
            {children}
          </div>
          <AppTabBar workspaceSlug={workspace.slug} />
          <FeedbackControl workspaceId={workspace.id} />
        </div>
      )}
      <React.Suspense fallback={null}>
        <SettingsOverlay />
      </React.Suspense>
    </WorkspaceContextScope>
  );
}
