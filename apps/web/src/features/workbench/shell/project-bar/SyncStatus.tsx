"use client";

import * as stylex from "@stylexjs/stylex";

import { t } from "@/lib/i18n";

import { projectBarStyles as s } from "./project-bar.styles";
import type { SyncStatus as SyncStatusValue } from "./sync-status-model";

const DOT = {
  draft: s.dotQuiet,
  saving: s.dotPending,
  saved: s.dotSaved,
  "unsaved-decisions": s.dotWarning,
  viewer: s.dotQuiet,
  offline: s.dotWarning,
  paused: s.dotWarning,
} as const;

/**
 * The sync word: a dot and "Saved", "Saving…", "Not saved yet", "View only",
 * the count of unsaved review decisions, or an offline sentence. Text, never a disabled button (S8). The wide and compact
 * bars never both mount it, so the name "Sync status" stays unique.
 */
export function SyncStatus({ status }: { status: SyncStatusValue }) {
  return (
    <span
      role="status"
      aria-label={t("project.sync.label")}
      data-sync={status.kind}
      {...stylex.props(s.sync)}
    >
      <span aria-hidden="true" {...stylex.props(s.dot, DOT[status.kind])} />
      {status.label}
    </span>
  );
}
