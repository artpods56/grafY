"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import {
  Filter,
  GitBranch,
  Link2,
  Pin,
  Unlink,
  type LucideIcon,
} from "lucide-react";

import { IconButton } from "@/components/ui/button";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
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
  // when nothing is selected.
  tinted: {
    backgroundColor: tokens.colorAccentSoft,
    color: tokens.colorTextEmphasis,
  },
  // Linked right now, as the pane that drives the others or one that follows
  // it: the icon takes the shared linked colour, the colour of the record in
  // hand in every linked pane.
  linked: {
    color: tokens.colorLinked,
  },
  driving: {
    color: tokens.colorLinked,
    backgroundColor: tokens.colorLinkedSoft,
  },
  menu: {
    minWidth: 236,
    maxWidth: 320,
  },
  provenance: {
    margin: 0,
    paddingBlock: tokens.space1,
    paddingInline: tokens.space2,
    fontSize: tokens.fontSizeXs,
    lineHeight: tokens.lineHeightBody,
    color: tokens.colorMuted,
    overflowWrap: "anywhere",
  },
});

export interface PaneSyncControlProps {
  readonly mode: PaneSyncMode;
  readonly onModeChange: (mode: PaneSyncMode) => void;
  /** The pane is showing another pane's linked items right now. */
  readonly receiving?: boolean;
  /** The pane's selection is the one the other panes follow. */
  readonly driving?: boolean;
  /** Where this pane's linked items come from, or that it drives the others. */
  readonly provenanceSummary?: string | null;
  /** Opens the Stage's data-flow drawer. */
  readonly onInspectFlow?: () => void;
}

/**
 * The pane header's sync menu: how this pane follows the others. The trigger
 * is an icon whose colour says whether the pane is linked right now; its
 * tooltip names the pane it follows.
 */
export function PaneSyncControl({
  mode,
  onModeChange,
  receiving = false,
  driving = false,
  provenanceSummary = null,
  onInspectFlow,
}: PaneSyncControlProps) {
  const provenance = provenanceSummary?.trim() || null;
  const current =
    PANE_SYNC_MODES.find((option) => option.mode === mode) ??
    PANE_SYNC_MODES[0]!;
  const Icon = current.icon;
  const look = driving
    ? s.driving
    : receiving
      ? s.linked
      : mode === "filter" || mode === "pinned"
        ? s.tinted
        : undefined;
  return (
    <Menu>
      <MenuTrigger
        render={
          <IconButton
            size="sm"
            variant="ghost"
            label={`Linked selection: ${current.label}`}
            title={provenance ?? `${current.label}: ${current.hint}`}
            data-pane-sync={mode}
            data-pane-sync-receiving={receiving ? "" : undefined}
            data-pane-sync-driving={driving ? "" : undefined}
            xstyle={look}
          />
        }
      >
        <Icon size={14} aria-hidden="true" />
      </MenuTrigger>
      <MenuContent align="end" xstyle={s.menu}>
        {provenance ? (
          <>
            <p data-pane-sync-provenance="" {...stylex.props(s.provenance)}>
              {provenance}
            </p>
            <MenuSeparator />
          </>
        ) : null}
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
        {onInspectFlow ? (
          <>
            <MenuSeparator />
            <MenuItem
              icon={<GitBranch size={14} />}
              data-pane-sync-inspect-flow=""
              onClick={onInspectFlow}
            >
              Show data flow
            </MenuItem>
          </>
        ) : null}
      </MenuContent>
    </Menu>
  );
}
