"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Filter, Link2, Pin, Unlink, type LucideIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Menu,
  MenuContent,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "@/components/ui/menu";
import { tokens } from "@/lib/stylex/tokens.stylex";

import type { PaneSyncMode } from "../../artifacts/artifact-interactions";

interface SyncModeOption {
  readonly mode: PaneSyncMode;
  readonly label: string;
  readonly hint: string;
  readonly icon: LucideIcon;
}

/** The four ways a pane can answer another pane's selection (ADR 0031). */
export const PANE_SYNC_MODES: readonly SyncModeOption[] = [
  {
    mode: "follow",
    label: "Follow",
    hint: "Highlight & focus linked items",
    icon: Link2,
  },
  {
    mode: "filter",
    label: "Filter",
    hint: "Show only linked items",
    icon: Filter,
  },
  {
    mode: "pinned",
    label: "Pinned",
    hint: "Hold current linked items",
    icon: Pin,
  },
  {
    mode: "off",
    label: "Off",
    hint: "Independent of other panes",
    icon: Unlink,
  },
];

function isPaneSyncMode(value: unknown): value is PaneSyncMode {
  return PANE_SYNC_MODES.some((option) => option.mode === value);
}

const s = stylex.create({
  // Filter and Pinned change what the pane shows, so the trigger says so even
  // when nothing is selected; Follow says so only while it is linked.
  tinted: {
    backgroundColor: tokens.colorAccentSoft,
    color: tokens.colorTextEmphasis,
  },
  menu: {
    minWidth: 236,
  },
});

export interface PaneSyncControlProps {
  readonly mode: PaneSyncMode;
  readonly onModeChange: (mode: PaneSyncMode) => void;
  /** The pane is showing another pane's linked items right now. */
  readonly receiving?: boolean;
}

/** The pane header's sync menu: how this pane follows the others. */
export function PaneSyncControl({
  mode,
  onModeChange,
  receiving = false,
}: PaneSyncControlProps) {
  const current =
    PANE_SYNC_MODES.find((option) => option.mode === mode) ??
    PANE_SYNC_MODES[0]!;
  const Icon = current.icon;
  const tinted = mode === "filter" || mode === "pinned" || receiving;
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            size="xs"
            variant="ghost"
            aria-label={`Linked selection: ${current.label}`}
            title={current.hint}
            data-pane-sync={mode}
            data-pane-sync-receiving={receiving ? "" : undefined}
            xstyle={tinted ? s.tinted : undefined}
          />
        }
      >
        <Icon size={13} aria-hidden="true" />
        {current.label}
      </MenuTrigger>
      <MenuContent align="end" xstyle={s.menu}>
        <MenuRadioGroup
          value={mode}
          onValueChange={(next: unknown) => {
            if (isPaneSyncMode(next) && next !== mode) onModeChange(next);
          }}
        >
          {PANE_SYNC_MODES.map((option) => {
            const OptionIcon = option.icon;
            return (
              <MenuRadioItem
                key={option.mode}
                value={option.mode}
                icon={<OptionIcon size={14} />}
                detail={option.hint}
                closeOnClick
              >
                {option.label}
              </MenuRadioItem>
            );
          })}
        </MenuRadioGroup>
      </MenuContent>
    </Menu>
  );
}
