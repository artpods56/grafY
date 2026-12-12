"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { GitBranch, ListChecks, SlidersHorizontal } from "lucide-react";

import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "@/components/ui/menu";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { ArtifactTypeIcon } from "../../artifacts/artifact-type-icon";
import { artifactTypeColor } from "../../config-ui/nodes.css";

import {
  PANE_SOURCE_GROUPS,
  samePaneSource,
  type PaneSourceMark,
  type PaneSourceOption,
} from "./pane-source-options";
import type { PaneSource } from "./stage-types";

export {
  PANE_SOURCE_GROUPS,
  samePaneSource,
  type PaneSourceGroup,
  type PaneSourceMark,
  type PaneSourceOption,
} from "./pane-source-options";

export interface PaneSourcePickerProps {
  /** The button that opens the menu: a pane title, a Split right action. */
  readonly trigger: React.ReactElement;
  readonly options: readonly PaneSourceOption[];
  /** What the pane shows now; its row carries the check. None when splitting. */
  readonly currentSource?: PaneSource | null;
  readonly onSelect: (source: PaneSource) => void;
  readonly emptyLabel?: string;
}

/** No option has this id, so a pane with no matching option checks nothing. */
const NO_OPTION = "";

const s = stylex.create({
  panel: { minWidth: "240px", maxWidth: "min(360px, calc(100vw - 16px))" },
  empty: {
    margin: 0,
    paddingBlock: tokens.space3,
    paddingInline: tokens.space3,
    fontSize: tokens.fontSizeSm,
    lineHeight: tokens.lineHeightTight,
    color: tokens.colorMuted,
  },
});

/**
 * One row's leading icon: the artifact family for an artifact row, tinted with
 * the colour its type wears on the canvas, or the fixed mark of a settings or
 * decision row. Lucide icons draw with `currentColor`, so the span tints them.
 */
export function PaneSourceMarkIcon({
  mark,
}: {
  readonly mark: PaneSourceMark;
}) {
  const color =
    mark.kind === "artifact"
      ? artifactTypeColor(mark.artifactTypeId ?? "", tokens.colorMuted)
      : mark.kind === "decisions" || mark.kind === "flow"
        ? tokens.colorAccent
        : tokens.colorMuted;
  return (
    <span aria-hidden="true" style={{ color }}>
      {mark.kind === "settings" ? (
        <SlidersHorizontal size={13} />
      ) : mark.kind === "decisions" ? (
        <ListChecks size={13} />
      ) : mark.kind === "flow" ? (
        <GitBranch size={13} />
      ) : (
        <ArtifactTypeIcon artifactType={mark.artifactTypeId ?? ""} />
      )}
    </span>
  );
}

/**
 * The menu that says what a pane shows: switch the current pane's source, or
 * choose what the new pane of a split opens with. Options are grouped under
 * Canvas cards, Step outputs and Step settings, in that order, and an empty
 * group is left out.
 */
export function PaneSourcePicker({
  trigger,
  options,
  currentSource = null,
  onSelect,
  emptyLabel = "Nothing on this canvas to show yet",
}: PaneSourcePickerProps) {
  const current =
    options.find((option) => samePaneSource(option.source, currentSource))
      ?.id ?? NO_OPTION;
  const groups = PANE_SOURCE_GROUPS.map((group) => ({
    ...group,
    options: options.filter((option) => option.group === group.id),
  })).filter((group) => group.options.length > 0);

  return (
    <Menu>
      <MenuTrigger render={trigger} />
      <MenuContent xstyle={s.panel}>
        {groups.length === 0 ? (
          <p data-pane-source-empty="" {...stylex.props(s.empty)}>
            {emptyLabel}
          </p>
        ) : (
          <MenuRadioGroup
            value={current}
            onValueChange={(id: unknown) => {
              const picked = options.find((option) => option.id === id);
              if (picked) onSelect(picked.source);
            }}
          >
            {groups.map((group, index) => (
              <React.Fragment key={group.id}>
                {index > 0 ? <MenuSeparator /> : null}
                <MenuGroup data-pane-source-group={group.id}>
                  <MenuLabel>{group.label}</MenuLabel>
                  {group.options.map((option) => (
                    <MenuRadioItem
                      key={option.id}
                      value={option.id}
                      icon={<PaneSourceMarkIcon mark={option.mark} />}
                      detail={option.detail}
                      closeOnClick
                    >
                      {option.label}
                    </MenuRadioItem>
                  ))}
                </MenuGroup>
              </React.Fragment>
            ))}
          </MenuRadioGroup>
        )}
      </MenuContent>
    </Menu>
  );
}
