"use client";

import * as React from "react";

import { t } from "@/lib/i18n";

import { ReviewLine } from "./ReviewLine";

/**
 * ◐ New reading (§8.3): the step read this page again after it was
 * corrected. The correction stays applied until a person chooses; Keep my
 * correction is the default. Compare arrives with compare (14c).
 */
export function NewReadingBanner({
  onKeep,
  onUseNew,
  disabled = false,
}: {
  onKeep: () => void;
  onUseNew: () => void;
  disabled?: boolean;
}) {
  return (
    <ReviewLine
      kind="newReading"
      tone="warning"
      text={t("review.newReading")}
      actions={[
        {
          label: t("review.keepCorrection"),
          onClick: onKeep,
          primary: true,
          disabled,
        },
        { label: t("review.useNew"), onClick: onUseNew, disabled },
      ]}
    />
  );
}
