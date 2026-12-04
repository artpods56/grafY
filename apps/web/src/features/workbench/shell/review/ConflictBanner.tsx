"use client";

import * as React from "react";

import { t } from "@/lib/i18n";

import { ReviewLine } from "./ReviewLine";

/**
 * A peer corrected the page being edited (§8.5, C-6): it never replaces the
 * draft. Keep mine goes back to the draft; Use theirs drops it.
 */
export function ConflictBanner({
  name,
  onKeepMine,
  onUseTheirs,
}: {
  /** Who corrected it; null when Review cannot tell. */
  name: string | null;
  onKeepMine: () => void;
  onUseTheirs: () => void;
}) {
  return (
    <ReviewLine
      kind="conflict"
      tone="warning"
      role="alert"
      text={t("review.conflict", { name: name ?? t("review.peer") })}
      actions={[
        { label: t("review.keepMine"), onClick: onKeepMine, primary: true },
        {
          label: name
            ? t("review.useTheirs", { name })
            : t("review.useTheirsUnknown"),
          onClick: onUseTheirs,
        },
      ]}
    />
  );
}
