"use client";

import "./globals.css";

import { RouteError } from "@/components/route-error";
import { Button } from "@/components/ui/button";
import { LOCALE, t } from "@/lib/i18n";

/**
 * The last safety net: it replaces the root layout, so it brings its own
 * `<html>` and `<body>` and none of the providers. It offers a hard reload as
 * well as a retry, because a failure this high may have left app state broken.
 */
export default function GlobalError({
  error,
  unstable_retry,
}: {
  error: Error & { digest?: string };
  unstable_retry: () => void;
}) {
  return (
    <html lang={LOCALE}>
      <body>
        <RouteError error={error} onRetry={unstable_retry} boundary="global">
          <Button variant="secondary" onClick={() => window.location.reload()}>
            {t("app.error.page.reload")}
          </Button>
        </RouteError>
      </body>
    </html>
  );
}
