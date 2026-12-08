"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Check } from "lucide-react";

import { commandSpec, type CommandId } from "../commands/registry";
import type { WorkbenchCommands } from "../commands/useWorkbenchCommands";
import { compactStyles as s } from "./compact.styles";

/**
 * One 48px row of a compact sheet (§4 F21): a 20px icon, a 14px label and,
 * for a disabled command, the reason as a second line.
 */
export function SheetRow({
  icon,
  label,
  reason,
  disabled = false,
  danger = false,
  checked,
  trailing,
  onSelect,
}: {
  icon?: React.ReactNode;
  label: string;
  reason?: string;
  disabled?: boolean;
  danger?: boolean;
  /** A radio row (a Graph, a Workspace): the current one is checked. */
  checked?: boolean;
  trailing?: React.ReactNode;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      aria-current={checked === true ? "true" : undefined}
      disabled={disabled}
      {...stylex.props(
        s.row,
        danger && s.rowDanger,
        checked === true && s.rowChecked,
      )}
      onClick={onSelect}
    >
      <span aria-hidden="true" {...stylex.props(s.rowIcon)}>
        {checked === true ? <Check size={18} /> : icon}
      </span>
      <span {...stylex.props(s.rowText)}>
        <span {...stylex.props(s.rowLabel)}>{label}</span>
        {disabled && reason ? (
          <span {...stylex.props(s.rowReason)}>{reason}</span>
        ) : null}
      </span>
      {trailing ? (
        <span {...stylex.props(s.rowTrailing)}>{trailing}</span>
      ) : null}
    </button>
  );
}

export function SheetGroupLabel({ children }: { children: React.ReactNode }) {
  return <h3 {...stylex.props(s.groupLabel)}>{children}</h3>;
}

export function SheetSeparator() {
  return <hr aria-hidden="true" {...stylex.props(s.separator)} />;
}

export function SheetRowList({ children }: { children: React.ReactNode }) {
  return <div {...stylex.props(s.rows)}>{children}</div>;
}

/**
 * Registry commands as sheet rows, in order: hidden ones are left out,
 * disabled ones say why. A `null` is a separator, dropped where nothing sits
 * on both sides of it. `onRun` runs the command (the sheet closes itself
 * first, so a dialog the command opens is not under it).
 */
export function CommandRows({
  ids,
  commands,
  onRun,
}: {
  ids: readonly (CommandId | null)[];
  commands: WorkbenchCommands;
  onRun: (id: CommandId) => void;
}) {
  const rows: (CommandId | null)[] = [];
  for (const id of ids) {
    if (id !== null && !commands.states[id].visible) continue;
    if (id === null && (rows.length === 0 || rows.at(-1) === null)) continue;
    rows.push(id);
  }
  while (rows.at(-1) === null) rows.pop();
  return (
    <>
      {rows.map((id, index) => {
        if (id === null) return <SheetSeparator key={`separator-${index}`} />;
        const spec = commandSpec(id);
        const Icon = spec.icon;
        return (
          <SheetRow
            key={id}
            icon={<Icon size={20} />}
            label={commands.label(id)}
            reason={commands.reason(id)}
            disabled={!commands.states[id].enabled}
            danger={spec.danger}
            onSelect={() => onRun(id)}
          />
        );
      })}
    </>
  );
}
