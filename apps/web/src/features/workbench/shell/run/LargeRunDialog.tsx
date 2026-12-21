"use client";

import * as React from "react";

import { t } from "@/lib/i18n";

import { ConfirmDialog } from "../dialogs/ConfirmDialog";
import type { LargeRun } from "./run-launch-types";

export type { LargeRun };

/**
 * The large-run confirm (§7.1): "Process {count} items with {engine}?" before a
 * big batch goes to a paid engine.
 */
export function LargeRunDialog({
  run,
  onConfirm,
  onOpenChange,
}: {
  readonly run: LargeRun | null;
  readonly onConfirm: () => void;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const title = run
    ? run.count === null
      ? t("run.large.unknown", { engine: run.engine })
      : t("run.large.title", { count: run.count, engine: run.engine })
    : "";
  return (
    <ConfirmDialog
      open={run !== null}
      title={title}
      message={run ? t("run.large.body", { engine: run.engine }) : ""}
      confirmLabel={t("run.large.run")}
      cancelLabel={t("run.large.cancel")}
      onConfirm={onConfirm}
      onOpenChange={onOpenChange}
    />
  );
}
