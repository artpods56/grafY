"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { useRouter } from "next/navigation";

import { ThresholdStatus } from "@/components/threshold-status";
import { useAuthSession } from "@/features/auth/AuthSessionBoundary";
import { TeamsSection } from "@/features/workspaces/settings-overlay/TeamsSection";
import {
  withSettingsParam,
  workspaceProjectsPath,
} from "@/features/workspaces/settings-overlay/settings-sections";
import { resolveSelectedWorkspace } from "@/features/workspaces/workspace-context";
import { WorkspaceRail } from "@/features/workspaces/WorkspaceRail";
import { useWorkspaces } from "@/hooks/use-api";
import { t } from "@/lib/i18n";

import { workspacesPageStyles as styles } from "./page.styles";

/**
 * `/workspaces` (§2.2): with a Workspace to land in, Settings › Teams over its
 * Projects page. Without one (a new account, or the list failed to load), the
 * create-or-join page, which is the same Teams section.
 */
export default function WorkspacesPage() {
  const router = useRouter();
  const { session, logout } = useAuthSession();
  const { data: workspaces, error } = useWorkspaces(session.user_id);
  const landing = resolveSelectedWorkspace(workspaces, undefined);

  React.useEffect(() => {
    if (!landing) return;
    router.replace(
      withSettingsParam(workspaceProjectsPath(landing.slug), "teams"),
    );
  }, [landing, router]);

  if (landing || (!workspaces && !error)) {
    return (
      <ThresholdStatus
        title={t("workspace.status.loading")}
        detail=""
        loading
      />
    );
  }

  return (
    <div className={stylex.props(styles.directory).className}>
      {workspaces ? (
        <WorkspaceRail
          workspaces={workspaces}
          session={session}
          onLogout={logout}
        />
      ) : null}
      <header className={stylex.props(styles.topBar).className}>
        <div className={stylex.props(styles.topBarInner).className}>
          <div className={stylex.props(styles.topBarTitleGroup).className}>
            <h1 className={stylex.props(styles.headerTitle).className}>
              {t("settings.section.teams")}
            </h1>
          </div>
        </div>
      </header>
      <main className={stylex.props(styles.main).className}>
        <TeamsSection />
      </main>
    </div>
  );
}
