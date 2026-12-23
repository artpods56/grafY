"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Square } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { phoneTouch } from "@/components/ui/touch-target";
import { t } from "@/lib/i18n";

import {
  OtherRunsButton,
  stopLabel,
  useRunActivity,
  type ActiveRunPillProps,
} from "./ActiveRunPill";
import { RunProgressLine } from "./RunProgressLine";
import { runStyles as s } from "./run.styles";

/**
 * The run strip (§4 F11, §7.1): above the phone's tab bar while your Run is
 * active. "◌ Text input · Working · ■ Stop", with the progress line on its
 * top edge.
 */
export function RunStrip({
  workingStep,
  model: base,
  onStop,
  onShowRuns,
}: ActiveRunPillProps & {
  /** The step working now, if one is. */
  readonly workingStep: string | null;
}) {
  const model = useRunActivity(base);
  const { progress, runId } = model;
  if (!progress || !runId) return null;
  const stopping = !model.enabled;
  const step = progress.items?.step ?? workingStep;
  const text = stopping
    ? t("run.stopping")
    : step
      ? progress.items
        ? t("run.strip.items", {
            step,
            done: progress.items.done,
            count: progress.items.total,
          })
        : t("run.strip.working", { step })
      : t("run.strip.steps", { done: progress.done, count: progress.total });
  return (
    <div
      role="status"
      aria-label={t("run.strip.label")}
      data-run-strip=""
      {...stylex.props(s.strip)}
    >
      <RunProgressLine key={runId} progress={progress} edge="top" />
      <Progress
        variant="ring"
        tone="info"
        value={null}
        label={t("run.strip.label")}
      />
      <span {...stylex.props(s.stripText)}>{text}</span>
      <OtherRunsButton model={model} compact onShowRuns={onShowRuns} />
      <Button
        aria-label={stopLabel(model)}
        size="sm"
        variant="secondary"
        disabled={stopping}
        xstyle={phoneTouch.on}
        onClick={() => onStop(runId)}
      >
        <Square size={12} aria-hidden="true" />
        {t("run.stop")}
      </Button>
    </div>
  );
}
