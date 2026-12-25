"use client";

import * as stylex from "@stylexjs/stylex";

import { StableLabel } from "@/components/ui/pending";
import { t } from "@/lib/i18n";

import { projectBarStyles as s } from "./project-bar.styles";
import type { SyncStatus as SyncStatusValue } from "./sync-status-model";

/** Keep routine saves quiet. Only unsaved work and offline states need emphasis. */
export function SyncStatus({ status }: { status: SyncStatusValue }) {
  const warning =
    status.kind === "offline" ||
    status.kind === "paused" ||
    status.kind === "unsaved-decisions" ||
    status.kind === "failed";
  return (
    <span
      role="status"
      aria-label={t("project.sync.label")}
      data-sync={status.kind}
      title={status.label}
      {...stylex.props(s.sync, warning && s.syncWarning)}
    >
      {status.kind === "saved" || status.kind === "saving" ? (
        <StableLabel
          label={status.label}
          alternate={
            status.kind === "saved"
              ? t("project.sync.saving")
              : t("project.sync.saved")
          }
        />
      ) : (
        status.label
      )}
    </span>
  );
}
