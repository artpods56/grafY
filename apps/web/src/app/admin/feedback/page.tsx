"use client";

import * as React from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { ThresholdStatus } from "@/components/threshold-status";
import { useAuthSession } from "@/features/auth/AuthSessionBoundary";
import { workspaceFeedbackReportsPath } from "@/features/workbench/routes";
import { resolveSelectedWorkspace } from "@/features/workspaces/workspace-context";
import { t } from "@/lib/i18n";
import { useWorkspaces } from "@/hooks/use-api";

/**
 * `/admin/feedback` no longer has a page of its own: the Feedback reports
 * inbox lives in the Workspace frame at
 * `/workspaces/{slug}/admin/feedback`. An old bookmark lands on the usual
 * Workspace's inbox.
 */
export default function AdminFeedbackRedirectPage() {
  const router = useRouter();
  const { session } = useAuthSession();
  const { data: workspaces, error, mutate } = useWorkspaces(session.user_id);
  const landing = resolveSelectedWorkspace(workspaces, undefined);

  React.useEffect(() => {
    if (landing) {
      router.replace(workspaceFeedbackReportsPath(landing.slug));
    } else if (workspaces) {
      router.replace("/workspaces");
    }
  }, [landing, router, workspaces]);

  if (error) {
    return (
      <ThresholdStatus
        title={t("workspace.status.unavailable")}
        detail=""
        action={
          <Button variant="secondary" size="md" onClick={() => void mutate()}>
            {t("workspace.status.tryAgain")}
          </Button>
        }
      />
    );
  }

  return (
    <ThresholdStatus title={t("workspace.status.loading")} detail="" loading />
  );
}
