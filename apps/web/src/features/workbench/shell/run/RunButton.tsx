"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Check, ChevronDown, Play, Square, TriangleAlert } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { Menu, MenuTrigger } from "@/components/ui/menu";
import { t } from "@/lib/i18n";

import type { RunButtonModel } from "./run-button-model";
import type { RunFreshness } from "./run-freshness-model";
import { RunMenuContent, type RunMenuProps } from "./RunMenu";
import { runStyles as s } from "./run.styles";

export interface RunButtonProps extends Omit<
  RunMenuProps,
  "blocked" | "outOfDate" | "graphLabel"
> {
  readonly model: RunButtonModel;
  readonly compact?: boolean;
  /**
   * In a View: the Run button reads as what is out of date, with Update, and
   * always at secondary weight so the View's own primary action stays the one.
   */
  readonly freshness?: RunFreshness | null;
  /** The main action: Run, or open Before you run (the caller decides). */
  readonly onRun: () => void;
  readonly onStop: () => void;
}

/**
 * Runs the active graph, or every out-of-date step on an unscoped canvas.
 * The full name remains available on compact screens. Views show freshness.
 */
export function RunButton({
  model,
  compact = false,
  freshness = null,
  onRun,
  onStop,
  onRunAll,
  allRunModel,
  commands,
  onShowStep,
  onShowRuns,
}: RunButtonProps) {
  const [menuOpen, setMenuOpen] = React.useState(false);
  if (model.kind === "hidden") return null;
  const warning =
    model.kind === "run" && model.blocked.length > 0 ? (
      <TriangleAlert
        size={13}
        aria-label={t("run.button.blocked")}
        data-run-blocked=""
      />
    ) : null;
  const menu = (
    <RunMenuContent
      commands={commands}
      allRunModel={allRunModel}
      onRunAll={onRunAll}
      graphLabel={model.graphLabel}
      blocked={model.blocked}
      outOfDate={freshness?.steps}
      onShowStep={onShowStep}
      onShowRuns={onShowRuns}
    />
  );
  const reason = model.reasonKey ? t(model.reasonKey) : undefined;
  const explain = (button: React.ReactElement) =>
    !model.enabled && reason ? (
      <Tooltip label={reason} side="bottom">
        <span
          role="group"
          aria-label={reason}
          tabIndex={0}
          {...stylex.props(s.split)}
        >
          {button}
        </span>
      </Tooltip>
    ) : (
      button
    );

  if (freshness && model.kind === "upToDate") {
    return (
      <Menu open={menuOpen} onOpenChange={setMenuOpen}>
        <MenuTrigger
          render={
            <Button
              variant="ghost"
              size="sm"
              aria-label={model.ariaLabel}
              data-run-freshness="fresh"
              xstyle={compact ? s.compactButton : s.mainAlone}
            />
          }
        >
          <Check size={14} aria-hidden="true" />
          {compact ? null : freshness.label}
        </MenuTrigger>
        {menu}
      </Menu>
    );
  }
  if (
    freshness &&
    (model.kind === "run" ||
      (model.kind === "disabled" && freshness.steps.length > 0))
  ) {
    const update = (
      <Button
        variant="secondary"
        size="sm"
        aria-label={
          compact
            ? `${freshness.label}. ${freshness.actionAriaLabel}`
            : freshness.actionAriaLabel
        }
        disabled={!model.enabled}
        aria-description={!model.enabled ? reason : undefined}
        data-run-update=""
        xstyle={compact ? [s.compactButton, s.mainAlone] : s.main}
        onClick={onRun}
      >
        {compact ? (
          <span aria-hidden="true" {...stylex.props(s.staleMark)} />
        ) : null}
        {freshness.actionLabel}
        {warning}
      </Button>
    );
    return (
      <span {...stylex.props(s.freshnessGroup)}>
        {!compact && model.othersLabel ? (
          <button
            type="button"
            {...stylex.props(s.others)}
            onClick={onShowRuns}
          >
            {model.othersLabel}
          </button>
        ) : null}
        {compact ? null : (
          <span
            role="status"
            data-run-freshness="stale"
            title={freshness.label}
            {...stylex.props(s.freshness)}
          >
            <span aria-hidden="true" {...stylex.props(s.staleMark)} />
            <span {...stylex.props(s.freshnessText)}>{freshness.label}</span>
          </span>
        )}
        {compact ? (
          explain(update)
        ) : (
          <span {...stylex.props(s.split)}>
            {explain(update)}
            <Menu open={menuOpen} onOpenChange={setMenuOpen}>
              <MenuTrigger
                render={
                  <Button
                    variant="secondary"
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
        )}
      </span>
    );
  }

  if (compact) {
    if (model.kind === "stop") {
      return (
        <Button
          variant="secondary"
          size="sm"
          aria-label={model.ariaLabel}
          disabled={!model.enabled}
          aria-description={!model.enabled ? reason : undefined}
          xstyle={s.compactButton}
          onClick={onStop}
        >
          <Square size={12} aria-hidden="true" />
          {model.enabled ? t("run.stop") : t("run.stopping")}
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
    return explain(
      <Button
        variant={model.kind === "run" ? "primary" : "secondary"}
        size="sm"
        aria-label={model.ariaLabel}
        title={reason ?? model.graphLabel}
        disabled={!model.enabled}
        aria-description={!model.enabled ? reason : undefined}
        xstyle={[s.compactButton, s.mainAlone]}
        onClick={onRun}
      >
        <Play size={14} aria-hidden="true" />
        <span aria-hidden="true">{model.shortLabel}</span>
        {warning}
      </Button>,
    );
  }

  const main =
    model.kind === "stop" ? (
      <Button
        variant="secondary"
        size="sm"
        aria-label={model.ariaLabel}
        disabled={!model.enabled}
        aria-description={!model.enabled ? reason : undefined}
        xstyle={s.main}
        onClick={onStop}
        title={model.label}
      >
        <Square size={12} aria-hidden="true" />
        <span {...stylex.props(s.actionLabel)}>{model.label}</span>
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
        title={model.graphLabel}
        disabled={!model.enabled}
        aria-description={!model.enabled ? reason : undefined}
        xstyle={s.main}
        onClick={onRun}
      >
        <Play size={12} aria-hidden="true" />
        <span {...stylex.props(s.actionLabel)}>{model.label}</span>
        {warning}
      </Button>
    );

  return (
    <span {...stylex.props(s.split)}>
      {model.othersLabel ? (
        <button type="button" {...stylex.props(s.others)} onClick={onShowRuns}>
          {model.othersLabel}
        </button>
      ) : null}
      {explain(main)}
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
