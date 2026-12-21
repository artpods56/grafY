"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { TriangleAlert } from "lucide-react";

import { Button } from "@/components/ui/button";
import { phoneTouch } from "@/components/ui/touch-target";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import type { RunButtonModel } from "../run/run-button-model";
import type { RunFreshness } from "../run/run-freshness-model";

const s = stylex.create({
  bar: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: tokens.space2,
    minHeight: "36px",
    paddingInline: tokens.space3,
    paddingBlock: tokens.space1,
    backgroundColor: tokens.colorSurface,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
    fontSize: tokens.fontSizeXs,
    color: tokens.colorText,
  },
  status: {
    display: "inline-flex",
    alignItems: "center",
    gap: tokens.space2,
    minWidth: 0,
  },
  dot: {
    flexShrink: 0,
    width: "7px",
    height: "7px",
    borderRadius: "50%",
    backgroundColor: tokens.colorWarning,
  },
  label: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  action: {
    flexShrink: 0,
  },
});

export interface StageFreshnessBarProps {
  readonly runModel: RunButtonModel;
  readonly freshness: RunFreshness | null;
  readonly compact?: boolean;
  readonly onUpdate: () => void;
}

/**
 * Contextual View freshness strip placed inside Stage directly above the stale
 * panes, rather than permanently pinned to the top-right ProjectBar. Quiet
 * (absent) when everything behind the View is up to date or actively running.
 */
export function StageFreshnessBar({
  runModel,
  freshness,
  compact = false,
  onUpdate,
}: StageFreshnessBarProps) {
  if (!freshness || freshness.steps.length === 0) return null;
  if (runModel.kind === "hidden" || runModel.kind === "stop") return null;
  const reason = runModel.reasonKey ? t(runModel.reasonKey) : undefined;
  const blocked = runModel.kind === "run" && runModel.blocked.length > 0;
  return (
    <div data-stage-freshness="stale" {...stylex.props(s.bar)}>
      <span role="status" title={freshness.label} {...stylex.props(s.status)}>
        <span aria-hidden="true" {...stylex.props(s.dot)} />
        <span {...stylex.props(s.label)}>{freshness.label}</span>
      </span>
      <span
        title={!runModel.enabled ? reason : undefined}
        {...stylex.props(s.action)}
      >
        <Button
          size="xs"
          variant="secondary"
          data-run-update=""
          aria-label={freshness.actionAriaLabel}
          aria-description={!runModel.enabled ? reason : undefined}
          disabled={!runModel.enabled}
          xstyle={compact ? phoneTouch.on : undefined}
          onClick={onUpdate}
        >
          {freshness.actionLabel}
          {blocked ? (
            <TriangleAlert
              size={12}
              aria-label={t("run.button.blocked")}
              data-run-blocked=""
            />
          ) : null}
        </Button>
      </span>
    </div>
  );
}
