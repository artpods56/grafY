"use client";

import * as React from "react";

import { Progress } from "@/components/ui/progress";
import { t } from "@/lib/i18n";

import type { RunProgress } from "./run-button-model";
import { runStyles as s } from "./run.styles";

/**
 * The 2px determinate line in `colorInfo` along the bottom edge of the
 * project bar while your Run is active (§7.1 Progress).
 */
export function RunProgressLine({
  progress,
  edge = "bottom",
}: {
  readonly progress: RunProgress | null;
  readonly edge?: "bottom" | "top";
}) {
  if (!progress) return null;
  const { done, total } = progress;
  return (
    <Progress
      value={total > 0 ? done : null}
      max={Math.max(1, total)}
      tone="info"
      thickness="thin"
      label={t("run.strip.label")}
      valueText={
        total > 0 ? t("run.strip.steps", { done, count: total }) : undefined
      }
      xstyle={edge === "bottom" ? s.progressLine : s.stripLine}
    />
  );
}
