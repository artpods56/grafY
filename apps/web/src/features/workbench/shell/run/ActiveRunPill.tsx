"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Square } from "lucide-react";

import { Button } from "@/components/ui/button";
import { phoneTouch } from "@/components/ui/touch-target";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { useItemsOf } from "../../cell-canvas/use-node-progress";
import type { RunActivityModel } from "./use-run-flow";
import type { RunButtonModel } from "./run-button-model";
import { runStyles } from "./run.styles";

const s = stylex.create({
  group: {
    display: "inline-flex",
    alignItems: "center",
    gap: tokens.space2,
    flexShrink: 0,
  },
  pill: {
    display: "inline-flex",
    alignItems: "center",
    gap: tokens.space2,
    paddingInline: "10px 4px",
    height: "28px",
    borderRadius: tokens.radiusLg,
    backgroundColor: tokens.colorSurfaceSunken,
    boxShadow: `inset 0 0 0 1px ${tokens.colorBorder}`,
    color: tokens.colorText,
    fontSize: tokens.fontSizeXs,
    whiteSpace: "nowrap",
    fontVariantNumeric: "tabular-nums",
  },
  pillCompact: {
    height: "36px",
    gap: tokens.space1,
    paddingInline: "8px 4px",
  },
  dot: {
    width: "6px",
    height: "6px",
    borderRadius: "50%",
    flexShrink: 0,
    backgroundColor: tokens.colorInfo,
  },
  label: {
    maxWidth: "clamp(96px, 16vw, 200px)",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
});

export interface ActiveRunPillProps {
  readonly model: RunActivityModel;
  readonly compact?: boolean;
  readonly onStop: (runId: string) => void;
  readonly onShowRuns: () => void;
}

export function useRunActivity(model: RunActivityModel) {
  const itemsOf = useItemsOf(Boolean(model.withItems));
  return itemsOf && model.withItems ? model.withItems(itemsOf) : model;
}

function activeProgressLabel(model: RunButtonModel, compact: boolean): string {
  if (!model.enabled) return t("run.stopping");
  if (compact) return model.shortLabel;
  const progress = model.progress;
  if (!progress) return model.label;
  if (progress.items) {
    return t("run.active.items", {
      step: progress.items.step,
      done: progress.items.done,
      count: progress.items.total,
    });
  }
  const count = t("run.active.steps", {
    done: progress.done,
    count: progress.total,
  });
  return model.targetName
    ? t("run.active.target", { name: model.targetName, progress: count })
    : count;
}

export function stopLabel(model: RunButtonModel): string {
  if (!model.enabled) return t("run.stopping");
  return model.targetName
    ? t("run.stopTarget", { name: model.targetName })
    : t("run.stopActive");
}

export function OtherRunsButton({
  model,
  compact,
  onShowRuns,
}: Pick<ActiveRunPillProps, "model" | "compact" | "onShowRuns">) {
  if (!model.othersLabel) return null;
  return (
    <Button
      size="xs"
      variant="ghost"
      aria-label={model.othersLabel}
      title={model.othersLabel}
      xstyle={compact ? phoneTouch.square : runStyles.others}
      onClick={onShowRuns}
    >
      {compact ? `+${model.othersCount}` : model.othersLabel}
    </Button>
  );
}

/**
 * Transient top-bar indicator shown ONLY while a Run is actively executing.
 * Disappears completely at rest so the top-right corner holds only Sync status
 * and presence.
 */
export function ActiveRunPill({
  model: base,
  compact = false,
  onStop,
  onShowRuns,
}: ActiveRunPillProps) {
  const model = useRunActivity(base);
  const { runId } = model;
  if (!runId && !model.othersLabel) return null;

  return (
    <span {...stylex.props(s.group)}>
      <OtherRunsButton
        model={model}
        compact={compact}
        onShowRuns={onShowRuns}
      />
      {runId ? (
        <span
          role="status"
          data-active-run=""
          {...stylex.props(s.pill, compact && s.pillCompact)}
        >
          <span aria-hidden="true" {...stylex.props(s.dot)} />
          <span {...stylex.props(s.label)}>
            {activeProgressLabel(model, compact)}
          </span>
          <Button
            size="xs"
            variant="secondary"
            aria-label={stopLabel(model)}
            disabled={!model.enabled}
            xstyle={compact ? phoneTouch.on : undefined}
            onClick={() => onStop(runId)}
          >
            <Square size={10} aria-hidden="true" />
            {model.enabled ? t("run.stop") : t("run.stopping")}
          </Button>
        </span>
      ) : null}
    </span>
  );
}
