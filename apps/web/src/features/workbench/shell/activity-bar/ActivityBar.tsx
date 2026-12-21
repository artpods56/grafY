"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { CircleHelp, Settings } from "lucide-react";

import { Tooltip, TooltipProvider } from "@/components/ui/tooltip";
import { AccountMenu } from "@/features/workspaces/AccountMenu";
import {
  HelpMenu,
  type HelpMenuExtraItem,
} from "@/features/workspaces/HelpMenu";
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
  nodes: "Alt+2",
  steps: "Alt+3",
  runs: "Alt+4",
};

const s = stylex.create({
  bar: {
    boxSizing: "border-box",
    width: "100%",
    height: "100%",
    display: "flex",
    flexDirection: "column",
    alignItems: "stretch",
    gap: "2px",
    paddingTop: "4px",
    paddingBottom: "8px",
    paddingInlineStart: "env(safe-area-inset-left, 0px)",
    backgroundColor: tokens.colorSurface,
    borderInlineEndWidth: 1,
    borderInlineEndStyle: "solid",
    borderInlineEndColor: tokens.colorDivider,
    color: tokens.colorMuted,
  },
  spacer: {
    flex: 1,
  },
  item: {
    ":active:not(:disabled):not([data-disabled]):not([aria-disabled=true])": {
      backgroundImage:
        "linear-gradient(light-dark(rgb(0 0 0 / 8%), rgb(255 255 255 / 12%)) 0 100%)",
    },
    position: "relative",
    flexShrink: 0,
    flex: "0 0 auto",
    height: "56px",
    minWidth: 0,
    marginInline: "6px",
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
      "@media (hover: hover) and (pointer: fine)": {
        ":hover:not(:disabled):not([data-disabled]):not([aria-disabled=true])":
          tokens.colorHover,
      },
    },
    color: {
      default: tokens.colorMuted,
      "@media (hover: hover) and (pointer: fine)": {
        ":hover:not(:disabled):not([data-disabled]):not([aria-disabled=true])":
          tokens.colorTextEmphasis,
      },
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
      "@media (hover: hover) and (pointer: fine)": {
        ":hover:not(:disabled):not([data-disabled]):not([aria-disabled=true])":
          tokens.colorAccentSoft,
      },
    },
    color: {
      default: tokens.colorTextEmphasis,
      "@media (hover: hover) and (pointer: fine)": {
        ":hover:not(:disabled):not([data-disabled]):not([aria-disabled=true])":
          tokens.colorTextEmphasis,
      },
    },
    "::before": {
      content: '""',
      position: "absolute",
      insetInlineStart: "-6px",
      top: "10px",
      bottom: "10px",
      width: "2px",
      borderRadius: "1px",
      backgroundColor: tokens.colorAccent,
    },
  },
  label: {
    display: "block",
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
    insetInlineStart: "calc(50% + 10px)",
    fontVariantNumeric: "tabular-nums",
    color: tokens.colorWarning,
    fontSize: "10px",
    fontWeight: 600,
    lineHeight: "14px",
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
  /** The panels this bar offers; every one by default, none on a Workspace page. */
  readonly views?: readonly PanelView[];
  readonly open: boolean;
  readonly view: PanelView;
  readonly onToggleView: (view: PanelView) => void;
  readonly badgeState: PanelBadgeState;
  /** Absent where the page has no shortcuts sheet (a Workspace page). */
  readonly onShortcuts?: () => void;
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
}

function Badge({ badge }: { badge: PanelBadge | null }) {
  if (!badge) return null;
  if (badge.kind === "ring") {
    return <span aria-hidden="true" {...stylex.props(s.ring)} />;
  }
  return (
    <span aria-hidden="true" {...stylex.props(s.count)}>
      {" "}
      {badge.count}
    </span>
  );
}

/**
 * The 64px activity bar (§4 F5): Files · Steps · Runs, then Help, Settings and
 * Account. Each item shows a 20px icon and an 11px label. Pressing the active
 * item closes the panel. Badges come from the panel modules, so a slice that
 * adds one never edits this file.
 * On compact the tab bar (`compact/CompactTabBar`) takes its place.
 */
export function ActivityBar({
  views = PANEL_VIEWS,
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
}: ActivityBarProps) {
  const menuSide = "right";
  const invitationHint = React.useId();
  const accountHint = React.useId();
  const invitations =
    invitationCount > 0
      ? t("settings.invitations.count", { count: invitationCount })
      : undefined;
  const bar = (
    <nav aria-label={t("panel.bar")} {...stylex.props(s.bar)}>
      {views.map((id) => {
        const panel = PANEL_MODULES[id];
        const Icon = panel.icon;
        const active = open && view === id;
        const label = t(panel.titleKey);
        const badge = panel.badge?.(badgeState) ?? null;
        return (
          <Tooltip key={id} label={label} shortcut={SHORTCUTS[id]} side="right">
            <button
              type="button"
              aria-label={
                badge?.kind === "count" ? `${label} ${badge.count}` : label
              }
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
              <Badge badge={badge} />
            </button>
          </Tooltip>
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
      <Tooltip
        side="right"
        label={invitations ?? t("settings.open")}
        disabled={!invitations}
      >
        <button
          type="button"
          aria-label={t("settings.open")}
          aria-describedby={invitations ? invitationHint : undefined}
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
      </Tooltip>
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
            aria-describedby={accountHint}
            title={account.name}
            {...stylex.props(s.item)}
          >
            <span aria-hidden="true" {...stylex.props(s.avatar)}>
              {account.initials}
            </span>
          </button>
        }
      />
      {invitations ? (
        <span hidden id={invitationHint}>
          {invitations}
        </span>
      ) : null}
      <span hidden id={accountHint}>
        {account.name}
      </span>
    </nav>
  );
  return <TooltipProvider>{bar}</TooltipProvider>;
}
