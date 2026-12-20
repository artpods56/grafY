"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { History, ListChecks, Play, RotateCw, Square } from "lucide-react";

import { Button } from "@/components/ui/button";
import { MenuContent, MenuItem, MenuSeparator } from "@/components/ui/menu";
import { t } from "@/lib/i18n";

import { formatShortcut } from "../commands/keymap";
import { commandSpec, type CommandId } from "../commands/registry";
import type { WorkbenchCommands } from "../commands/useWorkbenchCommands";
import { useMacPlatform } from "../commands/useWorkbenchCommands";

import type { RunButtonModel } from "./run-button-model";
import type { FreshnessStep } from "./run-freshness-model";
import type { PreflightBlock } from "./run-preflight";
import { runStyles as s } from "./run.styles";

/** Rows the View's menu lists before it cuts the rest to "and N more". */
const LISTED_STEPS = 8;

export interface RunMenuProps {
  readonly commands: WorkbenchCommands;
  readonly blocked: readonly PreflightBlock[];
  readonly graphLabel?: string;
  readonly allRunModel?: RunButtonModel;
  readonly onRunAll?: () => void;
  /**
   * In a View: the steps Update recomputes, listed above the actions with the
   * ones that call an engine marked. Absent on the Canvas.
   */
  readonly outOfDate?: readonly FreshnessStep[];
  readonly onShowStep: (nodeId: string) => void;
  readonly onShowRuns: () => void;
}

/**
 * Run ▾ (§7.1 Menu): run everything out of date, run the selection, Stop,
 * the blocked steps with their sentence and Show, and Show runs.
 */
export function RunMenuContent({
  commands,
  blocked,
  graphLabel,
  allRunModel,
  onRunAll,
  outOfDate: outOfDateSteps,
  onShowStep,
  onShowRuns,
}: RunMenuProps) {
  const mac = useMacPlatform();
  const hint = (id: CommandId) => {
    const shortcut = commandSpec(id).shortcut;
    return shortcut ? formatShortcut(shortcut, mac) : undefined;
  };
  const selected = commands.states["run.selected"];
  const stop = commands.states["run.stop"];
  const outOfDate = commands.states["run.outOfDate"];
  const retry = commands.states["run.retryFailed"];
  return (
    <MenuContent align="end" aria-label={t("run.button.menu")}>
      {outOfDateSteps && outOfDateSteps.length > 0 ? (
        <>
          <div {...stylex.props(s.menuNote)}>{t("run.freshness.menuLead")}</div>
          <ul data-run-out-of-date="" {...stylex.props(s.stepList)}>
            {outOfDateSteps.slice(0, LISTED_STEPS).map((step) => (
              <li
                key={step.id}
                data-run-step={step.id}
                {...stylex.props(s.stepRow)}
              >
                <span {...stylex.props(s.stepTitle)}>{step.title}</span>
                {step.expensive ? (
                  <span data-run-expensive="" {...stylex.props(s.stepCost)}>
                    {t("run.freshness.expensive")}
                  </span>
                ) : null}
              </li>
            ))}
            {outOfDateSteps.length > LISTED_STEPS ? (
              <li {...stylex.props(s.stepRow, s.stepMore)}>
                {t("run.freshness.more", {
                  count: outOfDateSteps.length - LISTED_STEPS,
                })}
              </li>
            ) : null}
          </ul>
          <MenuSeparator />
        </>
      ) : null}
      <MenuItem
        icon={<Play size={13} />}
        hint={hint("run.outOfDate")}
        disabled={!outOfDate.enabled}
        onClick={() => commands.run("run.outOfDate")}
      >
        {graphLabel ??
          (outOfDateSteps ? t("run.freshness.menuAll") : t("run.menu.all"))}
      </MenuItem>
      {graphLabel && onRunAll && allRunModel ? (
        <MenuItem
          icon={<Play size={13} />}
          disabled={!allRunModel.enabled || allRunModel.kind !== "run"}
          onClick={onRunAll}
        >
          {t("run.menu.all")}
        </MenuItem>
      ) : null}
      <MenuItem
        icon={<ListChecks size={13} />}
        hint={hint("run.selected")}
        disabled={!selected.visible || !selected.enabled}
        onClick={() => commands.run("run.selected")}
      >
        {t("run.menu.selected")}
      </MenuItem>
      <div {...stylex.props(s.menuNote)}>{t("run.menu.selectedHint")}</div>
      {retry.visible ? (
        <MenuItem
          icon={<RotateCw size={13} />}
          disabled={!retry.enabled}
          onClick={() => commands.run("run.retryFailed")}
        >
          {t("run.menu.retry")}
        </MenuItem>
      ) : null}
      {stop.visible ? (
        <MenuItem
          icon={<Square size={13} />}
          hint={hint("run.stop")}
          disabled={!stop.enabled}
          onClick={() => commands.run("run.stop")}
        >
          {t("run.stop")}
        </MenuItem>
      ) : null}
      {blocked.length > 0 ? (
        <>
          <MenuSeparator />
          {blocked.map((block) => (
            <div
              key={`${block.nodeId}:${block.kind}:${block.engineNodeId ?? block.portName ?? ""}`}
              {...stylex.props(s.blockedRow)}
            >
              <span {...stylex.props(s.blockedText)}>{block.sentence}</span>
              <Button
                size="xs"
                variant="ghost"
                onClick={() => onShowStep(block.nodeId)}
              >
                {t("notice.run.show")}
              </Button>
            </div>
          ))}
        </>
      ) : null}
      <MenuSeparator />
      <MenuItem
        icon={<History size={13} />}
        hint={hint("panel.runs")}
        onClick={onShowRuns}
      >
        {t("run.menu.history")}
      </MenuItem>
    </MenuContent>
  );
}
