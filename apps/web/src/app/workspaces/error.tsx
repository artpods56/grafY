"use client";

import { RouteError } from "@/components/route-error";
import { t } from "@/lib/i18n";

/**
 * Catches a failure in the Workspace layout (the header and activity bar) or in
 * the `/workspaces` page. It sits above the layout's chrome, so it draws a
 * plain page and leads back to `/`, which picks a Workspace.
 */
export default function WorkspacesError({
  error,
  unstable_retry,
}: {
  error: Error & { digest?: string };
  unstable_retry: () => void;
}) {
  return (
    <RouteError
      error={error}
      onRetry={unstable_retry}
      boundary="route /workspaces"
      back={{ href: "/", label: t("app.error.page.backToWorkspaces") }}
    />
  );
}
