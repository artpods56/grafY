"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronRight } from "lucide-react";

import { t } from "@/lib/i18n";
import { breakpoints } from "@/lib/stylex/breakpoints.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

import type { SettingsSectionId } from "./settings-sections";

const SECTION_LABEL = {
  general: "settings.section.general",
  members: "settings.section.members",
  teams: "settings.section.teams",
  invitations: "settings.section.invitations",
  keys: "settings.section.keys",
  packs: "settings.section.packs",
  tokens: "settings.section.tokens",
  mcp: "settings.section.mcp",
} as const satisfies Record<SettingsSectionId, string>;

export function settingsSectionLabel(section: SettingsSectionId): string {
  return t(SECTION_LABEL[section]);
}

const s = stylex.create({
  nav: {
    display: "grid",
    alignContent: "start",
    gap: "2px",
    padding: "12px 8px",
    minWidth: 0,
  },
  navList: {
    gap: 0,
    padding: 0,
  },
  item: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: "8px",
    width: "100%",
    minHeight: "32px",
    paddingBlock: "6px",
    paddingInline: "12px",
    borderWidth: 0,
    borderStyle: "none",
    borderRadius: tokens.radiusSm,
    backgroundColor: {
      default: "transparent",
      ":hover": tokens.colorHover,
    },
    color: tokens.colorText,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: tokens.fontSizeMd,
    fontWeight: 450,
    textAlign: "start",
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
    outlineOffset: "-2px",
  },
  itemActive: {
    backgroundColor: {
      default: tokens.colorAccentSoft,
      ":hover": tokens.colorAccentSoft,
    },
    color: tokens.colorTextEmphasis,
    fontWeight: 550,
    boxShadow: `inset 2px 0 0 ${tokens.colorAccent}`,
  },
  /** Level 1 on a phone: 52px rows with a chevron, divided by hairlines. */
  row: {
    minHeight: { default: "52px", [breakpoints.coarse]: "52px" },
    paddingInline: "16px",
    borderRadius: 0,
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
  },
  label: { flex: 1, minWidth: 0 },
  count: {
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeSm,
    fontVariantNumeric: "tabular-nums",
  },
  chevron: { color: tokens.colorSubtle, flexShrink: 0 },
});

/**
 * The Settings section nav (W6): a 200px column beside the content on wide
 * screens, the level-1 list of a full-screen sheet on a phone. ↑/↓ move
 * between items; choosing one switches section (a `replace`).
 */
export function SettingsNav({
  sections,
  active,
  invitationCount,
  variant = "column",
  onSelect,
}: {
  sections: readonly SettingsSectionId[];
  /** The open section; `null` on the phone list, where nothing is current. */
  active: SettingsSectionId | null;
  invitationCount: number;
  variant?: "column" | "list";
  onSelect: (section: SettingsSectionId) => void;
}) {
  const listRef = React.useRef<HTMLElement>(null);
  const onKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const items = [
      ...(listRef.current?.querySelectorAll<HTMLButtonElement>(
        "button[data-settings-section]",
      ) ?? []),
    ];
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    if (index < 0) return;
    event.preventDefault();
    const next =
      items[
        (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) %
          items.length
      ];
    next?.focus();
  };
  const list = variant === "list";
  return (
    <nav
      ref={listRef}
      aria-label={t("settings.nav")}
      onKeyDown={onKeyDown}
      {...stylex.props(s.nav, list && s.navList)}
    >
      {sections.map((section) => {
        const current = section === active;
        return (
          <button
            key={section}
            type="button"
            data-settings-section={section}
            aria-current={current ? "page" : undefined}
            onClick={() => onSelect(section)}
            {...stylex.props(s.item, list && s.row, current && s.itemActive)}
          >
            <span {...stylex.props(s.label)}>
              {settingsSectionLabel(section)}
            </span>
            {section === "invitations" && invitationCount > 0 ? (
              <span
                {...stylex.props(s.count)}
                aria-label={t("settings.invitations.count", {
                  count: invitationCount,
                })}
              >
                {`(${invitationCount})`}
              </span>
            ) : null}
            {list ? (
              <ChevronRight
                size={16}
                aria-hidden="true"
                {...stylex.props(s.chevron)}
              />
            ) : null}
          </button>
        );
      })}
    </nav>
  );
}
