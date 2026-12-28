"use client";

import * as stylex from "@stylexjs/stylex";
import { TriangleAlert } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { phoneTouch } from "@/components/ui/touch-target";
import { t } from "@/lib/i18n";

import type { RunButtonModel } from "./run-button-model";
import type { RunFreshness } from "./run-freshness-model";
import { runStyles as s } from "./run.styles";

interface ViewFreshnessProps {
  readonly model: RunButtonModel;
  readonly freshness: RunFreshness;
  readonly compact: boolean;
  readonly onUpdate: () => void;
}

export function ViewFreshness({
  model,
  freshness,
  compact,
  onUpdate,
}: ViewFreshnessProps) {
  const reason =
    !model.enabled && model.reasonKey ? t(model.reasonKey) : undefined;
  const blocked = model.kind === "run" && model.blocked.length > 0;
  const dot = <span aria-hidden="true" {...stylex.props(s.staleMark)} />;
  const update = (
    <Button
      size="xs"
      variant="secondary"
      data-run-update=""
      title={compact && !reason ? freshness.label : undefined}
      aria-label={
        compact
          ? `${freshness.label}. ${freshness.actionAriaLabel}`
          : freshness.actionAriaLabel
      }
      aria-description={reason}
      disabled={!model.enabled}
      xstyle={compact ? phoneTouch.on : s.viewUpdate}
      onClick={onUpdate}
    >
      {compact ? dot : null}
      {freshness.actionLabel}
      {blocked ? (
        <TriangleAlert
          size={12}
          aria-label={t("run.button.blocked")}
          data-run-blocked=""
        />
      ) : null}
    </Button>
  );

  return (
    <>
      {compact ? null : (
        <span
          role="status"
          data-run-freshness="stale"
          title={freshness.label}
          {...stylex.props(s.freshness)}
        >
          {dot}
          <span {...stylex.props(s.freshnessText)}>{freshness.label}</span>
        </span>
      )}
      {reason ? (
        <Tooltip label={reason} side="bottom">
          <span
            role="group"
            aria-label={reason}
            tabIndex={0}
            {...stylex.props(s.split)}
          >
            {update}
          </span>
        </Tooltip>
      ) : (
        update
      )}
    </>
  );
}
