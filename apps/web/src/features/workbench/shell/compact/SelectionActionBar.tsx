"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Ellipsis } from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { t } from "@/lib/i18n";

import { fitClearanceProps } from "../canvas-host/canvas-dom-contract";
import { commandSpec, type CommandId } from "../commands/registry";
import type { WorkbenchCommands } from "../commands/useWorkbenchCommands";
import { selectionBarLayout } from "../toolbar/selection-actions";
import { compactStyles as s } from "./compact.styles";

export interface SelectionActionBarProps {
  readonly commands: WorkbenchCommands;
  /** The one held card's name, when one card is held. */
  readonly name: string | null;
  /** Opens the More sheet with these commands. */
  readonly onMore: (ids: readonly CommandId[]) => void;
}

/** Replace the compact tabs with a single row. Touch users keep a direct exit. */
export function SelectionActionBar({
  commands,
  name,
  onMore,
}: SelectionActionBarProps) {
  const { count, primary, more } = selectionBarLayout(commands);
  const nameId = React.useId();
  return (
    <div
      role="toolbar"
      aria-label={t("selection.toolbar")}
      aria-describedby={name && count === 1 ? nameId : undefined}
      aria-orientation="horizontal"
      data-compact-bar="selection"
      {...fitClearanceProps}
      {...stylex.props(s.bottomBar, s.selectionBar)}
    >
      {name && count === 1 ? (
        <span id={nameId} hidden>
          {name}
        </span>
      ) : null}
      <BarCommand id="canvas.clearSelection" commands={commands} />
      {count > 1 ? (
        <span {...stylex.props(s.selectionLabel)}>
          {t("selection.count", { count })}
        </span>
      ) : null}
      {primary.map((id) => (
        <BarCommand key={id} id={id} commands={commands} />
      ))}
      {more.length > 0 ? (
        <IconButton
          size="md"
          aria-haspopup="dialog"
          label={t("selection.more")}
          xstyle={s.target}
          onClick={() => onMore(more)}
        >
          <Ellipsis size={20} />
        </IconButton>
      ) : null}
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
  const props = {
    disabled: !state.enabled,
    title: commands.reason(id),
    xstyle: s.target,
    onClick: (event: React.MouseEvent<HTMLButtonElement>) =>
      commands.run(id, { source: event.currentTarget }),
  };
  if (id === "canvas.openLarge" || id === "canvas.clearSelection") {
    return (
      <IconButton size="md" label={label} {...props}>
        <Icon size={18} />
      </IconButton>
    );
  }
  return (
    <Button size="sm" variant="ghost" {...props}>
      <Icon size={16} aria-hidden="true" {...stylex.props(s.selectionIcon)} />
      {label}
    </Button>
  );
}
