"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ListChecks, SlidersHorizontal } from "lucide-react";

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

import type { PaneSource } from "./stage-types";

export type PaneSourceGroup = "outputs" | "cards" | "steps";

/**
 * The row's leading mark. An artifact row carries its artifact type, so the
 * picker tints the icon with the same colour the type's ports and pipes wear
 * on the canvas; settings and decision rows name their fixed kind.
 */
export type PaneSourceMark =
  | { readonly kind: "artifact"; readonly artifactTypeId: string | null }
  | { readonly kind: "settings" }
  | { readonly kind: "decisions" };

export interface PaneSourceOption {
  readonly id: string;
  readonly group: PaneSourceGroup;
  readonly mark: PaneSourceMark;
  readonly label: string;
  readonly detail?: string;
  readonly source: PaneSource;
}

export interface PaneSourcePickerProps {
  /** The button that opens the menu: a pane title, a Split right action. */
  readonly trigger: React.ReactElement;
  readonly options: readonly PaneSourceOption[];
  /** What the pane shows now; its row carries the check. None when splitting. */
  readonly currentSource?: PaneSource | null;
  readonly onSelect: (source: PaneSource) => void;
  readonly emptyLabel?: string;
}

const GROUPS: readonly {
  readonly id: PaneSourceGroup;
  readonly label: string;
}[] = [
  // Cards come first: a graph holds a few of them and they carry the author's
  // own titles, while step outputs repeat operator names.
  { id: "cards", label: "Canvas cards" },
  { id: "outputs", label: "Step outputs" },
  { id: "steps", label: "Step settings" },
];

/** No option has this id, so a pane with no matching option checks nothing. */
const NO_OPTION = "";

/**
 * Whether two sources name the same thing. An artifact is compared by its ref,
 * not its display title, and a missing `historyId` is the latest run.
 */
export function samePaneSource(
  a: PaneSource | null | undefined,
  b: PaneSource | null | undefined,
): boolean {
  if (!a || !b) return false;
  switch (a.kind) {
    case "output":
      return (
        b.kind === "output" &&
        a.nodeId === b.nodeId &&
        a.port === b.port &&
        (a.historyId ?? null) === (b.historyId ?? null)
      );
    case "card":
      return b.kind === "card" && a.cardId === b.cardId;
    case "artifact":
      return (
        b.kind === "artifact" &&
        a.ref.artifact_id === b.ref.artifact_id &&
        a.ref.artifact_type === b.ref.artifact_type &&
        a.ref.schema_version === b.ref.schema_version &&
        (a.ref.content_hash ?? null) === (b.ref.content_hash ?? null)
      );
    case "node":
      return b.kind === "node" && a.nodeId === b.nodeId;
    case "review-slot":
      return b.kind === "review-slot" && a.role === b.role;
    case "decision-queue":
      return b.kind === "decision-queue" && a.nodeId === b.nodeId;
    default: {
      const exhaustive: never = a;
      return exhaustive;
    }
  }
}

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
function MarkIcon({ mark }: { readonly mark: PaneSourceMark }) {
  const color =
    mark.kind === "artifact"
      ? artifactTypeColor(mark.artifactTypeId ?? "", tokens.colorMuted)
      : mark.kind === "decisions"
        ? tokens.colorAccent
        : tokens.colorMuted;
  return (
    <span aria-hidden="true" style={{ color }}>
      {mark.kind === "settings" ? (
        <SlidersHorizontal size={13} />
      ) : mark.kind === "decisions" ? (
        <ListChecks size={13} />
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
  const groups = GROUPS.map((group) => ({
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
                      icon={<MarkIcon mark={option.mark} />}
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
