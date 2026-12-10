"use client";

import { useParams } from "next/navigation";

import { RouteError } from "@/components/route-error";
import { t } from "@/lib/i18n";
import { workspaceProjectsPath } from "@/features/workbench/routes";

/**
 * Catches a failure in the Projects page or the open Project, below the
 * Workspace layout: its header and activity bar stay, so the person can still
 * switch Workspace or open Settings. A failure of the Workbench itself lands here, because
 * the Workbench is drawn by the `projects` layout, and an `error.tsx` wraps the
 * layouts below its segment. Failures inside one viewer or card never reach it:
 * they are caught where they happen.
 */
export default function WorkspaceError({
  error,
  unstable_retry,
}: {
  error: Error & { digest?: string };
  unstable_retry: () => void;
}) {
  const { workspaceSlug } = useParams<{ workspaceSlug: string }>();
  return (
    <RouteError
      error={error}
      onRetry={unstable_retry}
      boundary="route /workspaces/[workspaceSlug]"
      back={{
        href: workspaceProjectsPath(workspaceSlug),
        label: t("app.error.page.backToProjects"),
      }}
    />
  );
}
