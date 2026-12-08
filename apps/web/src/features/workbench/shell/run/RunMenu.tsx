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

import type { PreflightBlock } from "./run-preflight";
import { runStyles as s } from "./run.styles";

export interface RunMenuProps {
  readonly commands: WorkbenchCommands;
  readonly blocked: readonly PreflightBlock[];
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
      <MenuItem
        icon={<Play size={13} />}
        hint={hint("run.outOfDate")}
        disabled={!outOfDate.enabled}
        onClick={() => commands.run("run.outOfDate")}
      >
        {t("run.menu.all")}
      </MenuItem>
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
