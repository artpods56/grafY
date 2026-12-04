"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { CircleHelp, Settings } from "lucide-react";

import { AccountMenu } from "@/features/workspaces/AccountMenu";
import {
  HelpMenu,
  type HelpMenuExtraItem,
} from "@/features/workspaces/HelpMenu";
import { breakpoints } from "@/lib/stylex/breakpoints.stylex";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import type { PanelBadge, PanelBadgeState } from "../panels/panel-module";
import { SIDE_PANEL_ELEMENT_ID } from "../panels/panel-state";
import {
  PANEL_MODULES,
  PANEL_VIEWS,
  type PanelView,
} from "../panels/panel-views";

const SHORTCUTS: Readonly<Record<PanelView, string>> = {
  files: "Alt+1",
  steps: "Alt+2",
  runs: "Alt+3",
};

const s = stylex.create({
  bar: {
    boxSizing: "border-box",
    width: "100%",
    height: "100%",
    display: "flex",
    flexDirection: { default: "column", [breakpoints.compact]: "row" },
    alignItems: "stretch",
    gap: { default: "2px", [breakpoints.compact]: 0 },
    paddingTop: { default: "4px", [breakpoints.compact]: 0 },
    paddingBottom: {
      default: "8px",
      [breakpoints.compact]: "env(safe-area-inset-bottom, 0px)",
    },
    paddingInlineStart: {
      default: "env(safe-area-inset-left, 0px)",
      [breakpoints.compact]: 0,
    },
    backgroundColor: tokens.colorSurface,
    borderInlineEndWidth: { default: 1, [breakpoints.compact]: 0 },
    borderTopWidth: { default: 0, [breakpoints.compact]: 1 },
    borderStyle: "solid",
    borderColor: tokens.colorDivider,
    color: tokens.colorMuted,
  },
  spacer: {
    flex: 1,
    display: { default: "block", [breakpoints.compact]: "none" },
  },
  item: {
    position: "relative",
    flexShrink: 0,
    flex: { default: "0 0 auto", [breakpoints.compact]: "1 1 0" },
    height: "56px",
    minWidth: 0,
    marginInline: { default: "6px", [breakpoints.compact]: 0 },
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: "3px",
    padding: 0,
    borderWidth: 0,
    borderRadius: tokens.radiusMd,
    backgroundColor: {
      default: "transparent",
      ":hover:not(:disabled)": tokens.colorHover,
    },
    color: {
      default: tokens.colorMuted,
      ":hover:not(:disabled)": tokens.colorTextEmphasis,
    },
    fontFamily: "inherit",
    fontSize: tokens.fontSizeXs,
    fontWeight: 500,
    lineHeight: "14px",
    cursor: "pointer",
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
    outlineOffset: "-2px",
  },
  itemActive: {
    backgroundColor: {
      default: tokens.colorAccentSoft,
      ":hover:not(:disabled)": tokens.colorAccentSoft,
    },
    color: {
      default: tokens.colorTextEmphasis,
      ":hover:not(:disabled)": tokens.colorTextEmphasis,
    },
    "::before": {
      content: '""',
      position: "absolute",
      insetInlineStart: { default: "-6px", [breakpoints.compact]: "30%" },
      insetInlineEnd: { default: "auto", [breakpoints.compact]: "30%" },
      top: { default: "10px", [breakpoints.compact]: 0 },
      bottom: { default: "10px", [breakpoints.compact]: "auto" },
      width: { default: "2px", [breakpoints.compact]: "auto" },
      height: { default: "auto", [breakpoints.compact]: "2px" },
      borderRadius: "1px",
      backgroundColor: tokens.colorAccent,
    },
  },
  label: {
    display: { default: "block", [breakpoints.compact]: "none" },
    maxWidth: "100%",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  ring: {
    position: "absolute",
    top: "7px",
    insetInlineEnd: "calc(50% - 18px)",
    width: "10px",
    height: "10px",
    boxSizing: "border-box",
    borderRadius: "999px",
    borderWidth: "1.5px",
    borderStyle: "solid",
    borderColor: tokens.colorAccent,
    borderTopColor: "transparent",
    animationName: "grafy-spin",
    animationDuration: {
      default: "1s",
      "@media (prefers-reduced-motion: reduce)": "0s",
    },
    animationIterationCount: "infinite",
    animationTimingFunction: "linear",
  },
  count: {
    position: "absolute",
    top: "4px",
    insetInlineEnd: "calc(50% - 22px)",
    minWidth: "16px",
    height: "16px",
    paddingInline: "4px",
    boxSizing: "border-box",
    borderRadius: "999px",
    backgroundColor: tokens.colorAccent,
    color: tokens.colorOnAccent,
    fontSize: "10px",
    fontWeight: 600,
    lineHeight: "16px",
    textAlign: "center",
    boxShadow: `0 0 0 2px ${tokens.colorSurface}`,
  },
  avatar: {
    width: "28px",
    height: "28px",
    display: "grid",
    placeItems: "center",
    borderRadius: "999px",
    backgroundColor: tokens.colorAccentSoft,
    color: tokens.colorTextEmphasis,
    fontSize: "10px",
    fontWeight: 600,
  },
});

export interface ActivityBarProps {
  readonly open: boolean;
  readonly view: PanelView;
  readonly onToggleView: (view: PanelView) => void;
  readonly badgeState: PanelBadgeState;
  readonly onShortcuts: () => void;
  /** Present for Operators. */
  readonly onOpenReports?: () => void;
  readonly helpExtraItems?: readonly HelpMenuExtraItem[];
  readonly onOpenSettings: () => void;
  readonly invitationCount: number;
  readonly account: {
    readonly name: string;
    readonly email: string | null;
    readonly initials: string;
    readonly onLogout: () => void;
  };
  /** The compact bottom row opens its menus upward. */
  readonly compact?: boolean;
}

function Badge({ badge }: { badge: PanelBadge | null }) {
  if (!badge) return null;
  if (badge.kind === "ring") {
    return <span aria-hidden="true" {...stylex.props(s.ring)} />;
  }
  return (
    <span aria-hidden="true" {...stylex.props(s.count)}>
      {badge.count}
    </span>
  );
}

/**
 * The 64px activity bar (§4 F5): Files · Steps · Runs, then Help, Settings and
 * Account. Each item shows a 20px icon and an 11px label. Pressing the active
 * item closes the panel. Badges come from the panel modules, so a slice that
 * adds one never edits this file.
 *
 * Until slice 07's tab bar, the compact frame draws this as a bottom row with
 * icons only (the interim phone frame).
 */
export function ActivityBar({
  open,
  view,
  onToggleView,
  badgeState,
  onShortcuts,
  onOpenReports,
  helpExtraItems,
  onOpenSettings,
  invitationCount,
  account,
  compact = false,
}: ActivityBarProps) {
  const menuSide = compact ? "top" : "right";
  return (
    <nav aria-label={t("panel.bar")} {...stylex.props(s.bar)}>
      {PANEL_VIEWS.map((id) => {
        const panel = PANEL_MODULES[id];
        const Icon = panel.icon;
        const active = open && view === id;
        const label = t(panel.titleKey);
        return (
          <button
            key={id}
            type="button"
            aria-label={label}
            aria-pressed={active}
            aria-keyshortcuts={SHORTCUTS[id]}
            aria-controls={active ? SIDE_PANEL_ELEMENT_ID : undefined}
            data-activity-item={id}
            {...stylex.props(s.item, active && s.itemActive)}
            onClick={() => onToggleView(id)}
          >
            <Icon size={20} aria-hidden="true" />
            <span aria-hidden="true" {...stylex.props(s.label)}>
              {label}
            </span>
            <Badge badge={panel.badge?.(badgeState) ?? null} />
          </button>
        );
      })}
      <span aria-hidden="true" {...stylex.props(s.spacer)} />
      <HelpMenu
        side={menuSide}
        align="end"
        onShortcuts={onShortcuts}
        onOpenReports={onOpenReports}
        extraItems={helpExtraItems}
        trigger={
          <button
            type="button"
            aria-label={t("help.title")}
            {...stylex.props(s.item)}
          >
            <CircleHelp size={20} aria-hidden="true" />
            <span aria-hidden="true" {...stylex.props(s.label)}>
              {t("help.title")}
            </span>
          </button>
        }
      />
      <button
        type="button"
        aria-label={t("settings.open")}
        title={
          invitationCount > 0
            ? t("settings.invitations.count", { count: invitationCount })
            : undefined
        }
        {...stylex.props(s.item)}
        onClick={onOpenSettings}
      >
        <Settings size={20} aria-hidden="true" />
        <span aria-hidden="true" {...stylex.props(s.label)}>
          {t("settings.open")}
        </span>
        <Badge
          badge={
            invitationCount > 0
              ? { kind: "count", count: invitationCount }
              : null
          }
        />
      </button>
      <AccountMenu
        side={menuSide}
        align="end"
        name={account.name}
        email={account.email}
        onLogout={account.onLogout}
        trigger={
          <button
            type="button"
            aria-label={t("account.menu")}
            title={account.name}
            {...stylex.props(s.item)}
          >
            <span aria-hidden="true" {...stylex.props(s.avatar)}>
              {account.initials}
            </span>
          </button>
        }
      />
    </nav>
  );
}
