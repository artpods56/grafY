"use client";

import * as React from "react";

import { SegmentedControl } from "@/components/ui/segmented-control";
import { t } from "@/lib/i18n";

export type WorkbenchMode = "canvas" | "view";

/**
 * The project bar's `Canvas | View` switch (§4 F1 item 5, Alt+R). View
 * opens the stage for this Graph. Canvas closes it.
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
        { value: "view", label: t("mode.view") },
      ]}
    />
  );
}
