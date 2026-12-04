"use client";

import * as React from "react";

import { SegmentedControl } from "@/components/ui/segmented-control";
import { t } from "@/lib/i18n";

export type WorkbenchMode = "canvas" | "review";

/**
 * The project bar's `Canvas | Review` switch (§4 F1 item 5, Alt+R). Review
 * opens the last output reviewed in this Graph, or the first reviewable one
 * (§8.1); Canvas closes Review.
 */
export function ModeSwitch({
  mode,
  onChange,
}: {
  readonly mode: WorkbenchMode;
  readonly onChange: (mode: WorkbenchMode) => void;
}) {
  return (
    <SegmentedControl<WorkbenchMode>
      aria-label={t("mode.label")}
      size="sm"
      value={mode}
      onValueChange={onChange}
      options={[
        { value: "canvas", label: t("mode.canvas") },
        { value: "review", label: t("mode.review") },
      ]}
    />
  );
}
