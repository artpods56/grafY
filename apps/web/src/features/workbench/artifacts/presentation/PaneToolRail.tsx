"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Wrench } from "lucide-react";

import { IconButton } from "@/components/ui/button";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from "@/components/ui/menu";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import type { PaneToolGroup, PaneToolItem } from "./chrome-types";

const s = stylex.create({
  rail: {
    display: "flex",
    alignItems: "center",
    gap: 2,
    flexShrink: 0,
  },
  divider: {
    flexShrink: 0,
    width: 1,
    height: 16,
    marginInline: 4,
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

/** Editing tools stay next to the pane title, even in a narrow split. */
export function PaneToolRail({
  groups,
  compact,
}: {
  groups: readonly PaneToolGroup[];
  compact: boolean;
}) {
  const label = t("stage.editor.tools");
  if (compact) {
    const onEscape = groups.find((group) => group.onEscape)?.onEscape;
    return (
      <Menu>
        <MenuTrigger
          onKeyDown={(event) => {
            if (
              onEscape &&
              event.key === "Escape" &&
              event.currentTarget.getAttribute("aria-expanded") !== "true"
            ) {
              event.stopPropagation();
              onEscape();
            }
          }}
          render={
            <IconButton size="xs" label={label} data-pane-slot="tool-rail" />
          }
        >
          <Wrench size={15} aria-hidden="true" />
        </MenuTrigger>
        <MenuContent aria-label={label}>
          {groups.map((group, index) => (
            <React.Fragment key={group.id}>
              {index > 0 && <MenuSeparator />}
              {group.items.map((item) => (
                <MenuItem
                  key={item.id}
                  icon={<item.icon size={15} aria-hidden="true" />}
                  hint={item.shortcut}
                  aria-keyshortcuts={item.shortcut}
                  aria-current={item.active}
                  active={item.active}
                  danger={item.tone === "danger"}
                  disabled={item.disabled}
                  onClick={item.onSelect}
                >
                  {item.label}
                </MenuItem>
              ))}
            </React.Fragment>
          ))}
        </MenuContent>
      </Menu>
    );
  }
  return (
    <div
      role="toolbar"
      aria-label={label}
      aria-orientation="horizontal"
      data-pane-slot="tool-rail"
      {...stylex.props(s.rail)}
    >
      {groups.map((group, index) => (
        <React.Fragment key={group.id}>
          {index > 0 ? (
            <div
              role="separator"
              aria-orientation="vertical"
              {...stylex.props(s.divider)}
            />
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
                size="sm"
                pressed={item.active}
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
