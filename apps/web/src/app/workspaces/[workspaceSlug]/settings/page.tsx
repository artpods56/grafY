"use client";

import * as React from "react";
import { useParams, useRouter } from "next/navigation";

import { ThresholdStatus } from "@/components/threshold-status";
import {
  settingsSectionFromHash,
  withSettingsParam,
  workspaceProjectsPath,
} from "@/features/workspaces/settings-overlay/settings-sections";
import { t } from "@/lib/i18n";

/**
 * The old Settings page, now a redirect to the Projects page with the Settings
 * overlay open (§2.2). The fragment (`#credentials`) never reaches the server,
 * so this stays a client page and reads it in an effect; a server `redirect()`
 * would drop it.
 */
export default function WorkspaceSettingsRedirectPage() {
  const router = useRouter();
  const { workspaceSlug } = useParams<{ workspaceSlug: string }>();
  React.useEffect(() => {
    const section = settingsSectionFromHash(window.location.hash);
    router.replace(
      withSettingsParam(workspaceProjectsPath(workspaceSlug), section),
    );
  }, [router, workspaceSlug]);
  return (
    <ThresholdStatus title={t("workspace.status.loading")} detail="" loading />
  );
}
