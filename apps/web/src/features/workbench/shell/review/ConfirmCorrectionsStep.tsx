"use client";

import * as React from "react";

import { t } from "@/lib/i18n";

import { ConfirmDialog } from "../dialogs/ConfirmDialog";

/**
 * The one-time question before the first correction of an output (§8.3,
 * D39): adding a step is an authoring act, so it happens only on this
 * explicit confirm.
 */
export function ConfirmCorrectionsStep({
  open,
  step,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  /** The step the Corrections step goes after. */
  step: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  // The dialog closes before it confirms; a close that no confirm follows
  // backs out.
  const confirmed = React.useRef(false);
  return (
    <ConfirmDialog
      open={open}
      title={t("review.confirmStep.title", { step })}
      message={t("review.confirmStep.body")}
      confirmLabel={t("review.confirmStep.action")}
      onConfirm={() => {
        confirmed.current = true;
        onConfirm();
      }}
      onOpenChange={(next) => {
        if (next) return;
        queueMicrotask(() => {
          if (!confirmed.current) onCancel();
          confirmed.current = false;
        });
      }}
    />
  );
}
