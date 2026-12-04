"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Ellipsis } from "lucide-react";

import { IconButton } from "@/components/ui/button";
import { t } from "@/lib/i18n";

import { fitClearanceProps } from "../canvas-host/canvas-dom-contract";
import { selectionMenuIds } from "../canvas-menu/CanvasContextMenu";
import { commandSpec, type CommandId } from "../commands/registry";
import type { WorkbenchCommands } from "../commands/useWorkbenchCommands";
import { compactStyles as s } from "./compact.styles";

/** How many of §6.3's primary commands the bar shows before More. */
export const SELECTION_BAR_PRIMARY = 4;

/**
 * What the bar shows and what goes to More: §6.3's first four primary
 * commands, then everything else the card menu lists (Show on canvas sits in
 * the label row instead).
 */
export function selectionBarLayout(commands: WorkbenchCommands): {
  primary: readonly CommandId[];
  more: readonly CommandId[];
} {
  const primary = commands.layout.primary.slice(0, SELECTION_BAR_PRIMARY);
  const more = selectionMenuIds(commands).filter(
    (id) => !primary.includes(id) && id !== "canvas.show",
  );
  return { primary, more };
}

export interface SelectionActionBarProps {
  readonly commands: WorkbenchCommands;
  /** The one held card's name, when one card is held. */
  readonly name: string | null;
  /** Opens the More sheet with these commands. */
  readonly onMore: (ids: readonly CommandId[]) => void;
}

/**
 * The compact selection action bar (`toolbar "Selection actions"`, §4 F11):
 * it replaces the tab bar while something is held. "{n} selected · {name}"
 * with ✕ and ⌖ Show on canvas over four primary commands and More.
 */
export function SelectionActionBar({
  commands,
  name,
  onMore,
}: SelectionActionBarProps) {
  const { primary, more } = selectionBarLayout(commands);
  const { cardCount, pipeCount } = commands.context.selection;
  const count = t("selection.count", { count: cardCount || pipeCount });
  const show = commands.states["canvas.show"];
  return (
    <div
      role="toolbar"
      aria-label={t("selection.toolbar")}
      aria-orientation="horizontal"
      data-compact-bar="selection"
      {...fitClearanceProps}
      {...stylex.props(s.bottomBar, s.selectionBar)}
    >
      <div {...stylex.props(s.selectionLabelRow)}>
        <IconButton
          size="md"
          variant="ghost"
          label={commands.label("canvas.clearSelection")}
          xstyle={s.target}
          onClick={() => commands.run("canvas.clearSelection")}
        >
          {React.createElement(commandSpec("canvas.clearSelection").icon, {
            size: 18,
          })}
        </IconButton>
        <span {...stylex.props(s.selectionLabel)}>
          {count}
          {name ? (
            <>
              {" · "}
              <span {...stylex.props(s.selectionName)}>{name}</span>
            </>
          ) : null}
        </span>
        {show.visible ? (
          <IconButton
            size="md"
            variant="ghost"
            label={commands.label("canvas.show")}
            disabled={!show.enabled}
            xstyle={s.target}
            onClick={() => commands.run("canvas.show")}
          >
            {React.createElement(commandSpec("canvas.show").icon, {
              size: 18,
            })}
          </IconButton>
        ) : (
          <span {...stylex.props(s.target)} />
        )}
      </div>
      <div {...stylex.props(s.selectionCommands)}>
        {primary.map((id) => (
          <BarCommand key={id} id={id} commands={commands} />
        ))}
        {more.length > 0 ? (
          <button
            type="button"
            aria-haspopup="dialog"
            aria-label={t("selection.more")}
            {...stylex.props(s.tab, s.target)}
            onClick={() => onMore(more)}
          >
            <Ellipsis size={20} aria-hidden="true" />
            <span aria-hidden="true" {...stylex.props(s.tabLabel)}>
              {t("selection.more")}
            </span>
          </button>
        ) : null}
      </div>
    </div>
  );
}

function BarCommand({
  id,
  commands,
}: {
  id: CommandId;
  commands: WorkbenchCommands;
}) {
  const state = commands.states[id];
  const Icon = commandSpec(id).icon;
  const label = commands.label(id);
  return (
    <button
      type="button"
      aria-label={label}
      disabled={!state.enabled}
      title={commands.reason(id)}
      {...stylex.props(s.tab, s.target)}
      onClick={(event) => commands.run(id, { source: event.currentTarget })}
    >
      <Icon size={20} aria-hidden="true" />
      <span aria-hidden="true" {...stylex.props(s.tabLabel)}>
        {label}
      </span>
    </button>
  );
}
