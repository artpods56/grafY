"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { IconButton } from "@/components/ui/button";
import { tokens } from "@/lib/stylex/tokens.stylex";

import type { PaneToolGroup, PaneToolItem } from "./chrome-types";

const s = stylex.create({
  rail: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: 2,
    flexShrink: 0,
    width: 40,
    boxSizing: "border-box",
    paddingBlock: 6,
    overflowY: "auto",
    overflowX: "hidden",
    scrollbarWidth: "none",
    backgroundColor: tokens.colorSurface,
    borderRightWidth: 1,
    borderRightStyle: "solid",
    borderRightColor: tokens.colorDivider,
  },
  divider: {
    flexShrink: 0,
    width: 20,
    height: 1,
    marginBlock: 4,
    backgroundColor: tokens.colorDivider,
  },
  /** An armed destructive tool (the eraser) keeps its red under the pressed ring. */
  dangerActive: {
    color: tokens.colorDanger,
  },
});

/** The tooltip text: the label, and the key that picks it. */
function toolTitle(item: PaneToolItem): string {
  if (!item.shortcut) return item.label;
  return `${item.label} (${item.shortcut})`;
}

/**
 * The pane's tool box: a 40px column on the left of the workspace. Groups are
 * split by a short hairline rather than a gap, so the rail keeps its rhythm.
 */
export function PaneToolRail({ groups }: { groups: readonly PaneToolGroup[] }) {
  return (
    <div
      role="toolbar"
      aria-orientation="vertical"
      data-pane-slot="tool-rail"
      {...stylex.props(s.rail)}
    >
      {groups.map((group, index) => (
        <React.Fragment key={group.id}>
          {index > 0 ? (
            <div role="separator" {...stylex.props(s.divider)} />
          ) : null}
          {group.items.map((item) => {
            const Icon = item.icon;
            const danger = item.tone === "danger";
            return (
              <IconButton
                key={item.id}
                label={item.label}
                title={toolTitle(item)}
                aria-keyshortcuts={item.shortcut}
                variant={danger ? "danger" : "ghost"}
                size="md"
                pressed={item.active ?? false}
                disabled={item.disabled}
                onClick={item.onSelect}
                onKeyDown={
                  group.onEscape
                    ? (event) => {
                        event.stopPropagation();
                        if (event.key === "Escape") group.onEscape?.();
                      }
                    : undefined
                }
                onKeyUp={
                  group.onEscape
                    ? (event) => event.stopPropagation()
                    : undefined
                }
                xstyle={danger && item.active ? s.dangerActive : undefined}
              >
                <Icon size={15} strokeWidth={1.75} aria-hidden="true" />
              </IconButton>
            );
          })}
        </React.Fragment>
      ))}
    </div>
  );
}
