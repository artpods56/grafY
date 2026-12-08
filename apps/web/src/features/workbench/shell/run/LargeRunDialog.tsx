"use client";

import * as React from "react";

import { t } from "@/lib/i18n";

import { ConfirmDialog } from "../dialogs/ConfirmDialog";

export interface LargeRun {
  /** Pages known from the document or the upstream output; null = unknown. */
  readonly count: number | null;
  readonly engine: string;
}

/**
 * The large-run confirm (§7.1): "Read {count} pages with {engine}?" before a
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
