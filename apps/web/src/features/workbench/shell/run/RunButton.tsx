"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Check, ChevronDown, Play, Square } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Menu, MenuTrigger } from "@/components/ui/menu";
import { Progress } from "@/components/ui/progress";
import { t } from "@/lib/i18n";

import type { RunButtonModel } from "./run-button-model";
import { RunMenuContent, type RunMenuProps } from "./RunMenu";
import { runStyles as s } from "./run.styles";

export interface RunButtonProps extends Omit<RunMenuProps, "blocked"> {
  readonly model: RunButtonModel;
  readonly compact?: boolean;
  /** The main action: Run, or open Before you run (the caller decides). */
  readonly onRun: () => void;
  readonly onStop: () => void;
}

/**
 * ▶ Run {n} steps ▾ (§7.1). The accessible name is always the full
 * `run.button.label` ("Run 3 steps") at every tier; the compact text
 * ("Run 3") is visual only.
 */
export function RunButton({
  model,
  compact = false,
  onRun,
  onStop,
  commands,
  onShowStep,
  onShowRuns,
}: RunButtonProps) {
  const [menuOpen, setMenuOpen] = React.useState(false);
  if (model.kind === "hidden") return null;
  const blockedDot =
    model.kind === "run" && model.blocked.length > 0 ? (
      <span aria-hidden="true" data-run-blocked="" {...stylex.props(s.dot)} />
    ) : null;
  const menu = (
    <RunMenuContent
      commands={commands}
      blocked={model.blocked}
      onShowStep={onShowStep}
      onShowRuns={onShowRuns}
    />
  );
  const reason = model.reasonKey ? t(model.reasonKey) : undefined;

  if (compact) {
    if (model.kind === "stop") {
      return (
        <Button
          variant="secondary"
          size="sm"
          aria-label={model.ariaLabel}
          xstyle={s.compactButton}
          onClick={onShowRuns}
        >
          <Progress
            variant="ring"
            tone="info"
            value={model.progress?.items?.done ?? model.progress?.done ?? 0}
            max={Math.max(
              1,
              model.progress?.items?.total ?? model.progress?.total ?? 1,
            )}
            label={t("run.strip.label")}
          />
          <span aria-hidden="true">{model.shortLabel}</span>
        </Button>
      );
    }
    if (model.kind === "upToDate") {
      return (
        <Menu open={menuOpen} onOpenChange={setMenuOpen}>
          <MenuTrigger
            render={
              <Button
                variant="secondary"
                size="sm"
                aria-label={model.ariaLabel}
                xstyle={s.compactButton}
              />
            }
          >
            <Check size={16} aria-hidden="true" />
          </MenuTrigger>
          {menu}
        </Menu>
      );
    }
    return (
      <Button
        variant={model.kind === "run" ? "primary" : "secondary"}
        size="sm"
        aria-label={model.ariaLabel}
        title={reason}
        disabled={!model.enabled}
        xstyle={[s.compactButton, s.mainAlone]}
        onClick={onRun}
      >
        <Play size={14} aria-hidden="true" />
        <span aria-hidden="true">{model.shortLabel}</span>
        {blockedDot}
      </Button>
    );
  }

  const main =
    model.kind === "stop" ? (
      <Button
        variant="secondary"
        size="sm"
        aria-label={model.ariaLabel}
        disabled={!model.enabled}
        xstyle={s.main}
        onClick={onStop}
      >
        <Square size={12} aria-hidden="true" />
        {model.label}
      </Button>
    ) : model.kind === "upToDate" ? (
      <Button
        variant="secondary"
        size="sm"
        aria-label={model.ariaLabel}
        xstyle={s.main}
        onClick={() => setMenuOpen(true)}
      >
        <Check size={14} aria-hidden="true" />
        {model.label}
      </Button>
    ) : (
      <Button
        variant={model.kind === "run" ? "primary" : "secondary"}
        size="sm"
        aria-label={model.ariaLabel}
        disabled={!model.enabled}
        xstyle={s.main}
        onClick={onRun}
      >
        <Play size={12} aria-hidden="true" />
        {model.label}
        {blockedDot}
      </Button>
    );

  return (
    <span {...stylex.props(s.split)}>
      {model.othersLabel ? (
        <button type="button" {...stylex.props(s.others)} onClick={onShowRuns}>
          {model.othersLabel}
        </button>
      ) : null}
      {reason && !model.enabled ? (
        <span title={reason} {...stylex.props(s.split)}>
          {main}
        </span>
      ) : (
        main
      )}
      <Menu open={menuOpen} onOpenChange={setMenuOpen}>
        <MenuTrigger
          render={
            <Button
              variant={model.tone === "primary" ? "primary" : "secondary"}
              size="sm"
              aria-label={t("run.button.menu")}
              xstyle={s.caret}
            />
          }
        >
          <ChevronDown size={14} aria-hidden="true" />
        </MenuTrigger>
        {menu}
      </Menu>
    </span>
  );
}
