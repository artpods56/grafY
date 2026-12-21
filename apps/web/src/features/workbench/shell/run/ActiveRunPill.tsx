"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Square } from "lucide-react";

import { Button } from "@/components/ui/button";
import { phoneTouch } from "@/components/ui/touch-target";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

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
  readonly model: RunButtonModel;
  readonly compact?: boolean;
  readonly onStop: () => void;
  readonly onShowRuns: () => void;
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
  return t("run.active.steps", { done: progress.done, count: progress.total });
}

/**
 * Transient top-bar indicator shown ONLY while a Run is actively executing.
 * Disappears completely at rest so the top-right corner holds only Sync status
 * and presence.
 */
export function ActiveRunPill({
  model,
  compact = false,
  onStop,
  onShowRuns,
}: ActiveRunPillProps) {
  const showOwn = model.kind === "stop";
  const showOthers = !compact && Boolean(model.othersLabel);
  if (!showOwn && !showOthers) return null;

  return (
    <span {...stylex.props(s.group)}>
      {showOthers ? (
        <button
          type="button"
          {...stylex.props(runStyles.others)}
          onClick={onShowRuns}
        >
          {model.othersLabel}
        </button>
      ) : null}
      {showOwn ? (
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
            aria-label={model.ariaLabel}
            disabled={!model.enabled}
            xstyle={compact ? phoneTouch.on : undefined}
            onClick={onStop}
          >
            <Square size={10} aria-hidden="true" />
            {model.enabled ? t("run.stop") : t("run.stopping")}
          </Button>
        </span>
      ) : null}
    </span>
  );
}
