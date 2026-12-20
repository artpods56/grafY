"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { BookOpenCheck, Plus } from "lucide-react";

import { t } from "@/lib/i18n";

import type { PanelBadge, PanelBadgeState } from "../panels/panel-module";
import { SIDE_PANEL_ELEMENT_ID } from "../panels/panel-state";
import { PANEL_MODULES, type PanelView } from "../panels/panel-views";
import { compactStyles as s } from "./compact.styles";

/**
 * The tab bar's order: Files, Steps, ＋, View, Runs (§4 F5). The phone's ＋
 * opens the Add sheet, which is where it finds nodes, so it has no Nodes tab.
 */
const BEFORE_ADD: readonly PanelView[] = ["files", "steps"];
const AFTER_ADD: readonly PanelView[] = ["runs"];

export interface CompactTabBarProps {
  readonly open: boolean;
  readonly view: PanelView;
  readonly onToggleView: (view: PanelView) => void;
  /** Opens the Add sheet; absent on a read-only Graph, which hides ＋. */
  readonly onAdd?: () => void;
  readonly addOpen?: boolean;
  /** Opens View (§8.1). The prop name stays `onReview` until Workbench is rewired. */
  readonly onReview?: () => void;
  readonly badgeState: PanelBadgeState;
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
 * The compact tab bar (`navigation "Project tabs"`, §4 F5, §3.4): 56px plus
 * the home indicator, 48 on a phone on its side. A tab opens its panel as a
 * sheet; the same tab closes it and another swaps it. ＋ opens the Add sheet,
 * which replaces the canvas dock on a phone.
 */
export function CompactTabBar({
  open,
  view,
  onToggleView,
  onAdd,
  addOpen = false,
  onReview,
  badgeState,
}: CompactTabBarProps) {
  const tab = (id: PanelView) => {
    const panel = PANEL_MODULES[id];
    const Icon = panel.icon;
    const active = open && view === id;
    const label = t(panel.titleKey);
    const badge = panel.badge?.(badgeState) ?? null;
    return (
      <button
        key={id}
        type="button"
        aria-label={badge?.kind === "count" ? `${label} ${badge.count}` : label}
        aria-pressed={active}
        aria-controls={active ? SIDE_PANEL_ELEMENT_ID : undefined}
        data-activity-item={id}
        {...stylex.props(s.tab, s.target, active && s.tabActive)}
        onClick={() => onToggleView(id)}
      >
        <Icon size={20} aria-hidden="true" />
        <span aria-hidden="true" {...stylex.props(s.tabLabel)}>
          {label}
        </span>
        <Badge badge={badge} />
      </button>
    );
  };
  return (
    <nav
      aria-label={t("panel.tabs")}
      data-compact-bar="tabs"
      {...stylex.props(s.bottomBar, s.tabBar)}
    >
      {BEFORE_ADD.map(tab)}
      {onAdd ? (
        <button
          type="button"
          aria-label={t("panel.add")}
          aria-haspopup="dialog"
          aria-expanded={addOpen}
          {...stylex.props(s.tab, s.target)}
          onClick={onAdd}
        >
          <span aria-hidden="true" {...stylex.props(s.addDisc)}>
            <Plus size={20} />
          </span>
        </button>
      ) : null}
      {onReview ? (
        <button
          type="button"
          aria-label={t("mode.view")}
          data-activity-item="review"
          {...stylex.props(s.tab, s.target)}
          onClick={onReview}
        >
          <BookOpenCheck size={20} aria-hidden="true" />
          <span aria-hidden="true" {...stylex.props(s.tabLabel)}>
            {t("mode.view")}
          </span>
        </button>
      ) : null}
      {AFTER_ADD.map(tab)}
    </nav>
  );
}
