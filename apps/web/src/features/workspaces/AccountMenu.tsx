"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { LogOut, Monitor, Moon, Sun } from "lucide-react";

import { type ThemePreference, useTheme } from "@/components/theme";
import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
  type MenuContentProps,
} from "@/components/ui/menu";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

const s = stylex.create({
  who: {
    display: "grid",
    gap: "2px",
    paddingBlock: tokens.space2,
    paddingInline: tokens.space3,
    minWidth: 0,
  },
  name: {
    color: tokens.colorTextEmphasis,
    fontSize: tokens.fontSizeSm,
    fontWeight: 600,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  email: {
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
});

const THEMES: readonly {
  value: ThemePreference;
  labelKey: "account.light" | "account.dark" | "account.system";
  icon: React.ReactNode;
}[] = [
  { value: "light", labelKey: "account.light", icon: <Sun size={13} /> },
  { value: "dark", labelKey: "account.dark", icon: <Moon size={13} /> },
  { value: "system", labelKey: "account.system", icon: <Monitor size={13} /> },
];

/**
 * The account menu (§6.2 App): who is signed in, Theme (Light · Dark · System)
 * and Sign out. The trigger is the caller's avatar.
 */
export function AccountMenu({
  trigger,
  name,
  email,
  onLogout,
  side = "right",
  align = "end",
}: {
  trigger: React.ReactElement;
  name: string;
  email: string | null;
  onLogout: () => void;
  side?: MenuContentProps["side"];
  align?: MenuContentProps["align"];
}) {
  const { preference, setPreference } = useTheme();
  return (
    <Menu>
      <MenuTrigger render={trigger} />
      <MenuContent side={side} align={align} aria-label={t("account.menu")}>
        <div {...stylex.props(s.who)}>
          <span {...stylex.props(s.name)}>{name}</span>
          {email ? <span {...stylex.props(s.email)}>{email}</span> : null}
        </div>
        <MenuSeparator />
        <MenuGroup>
          <MenuLabel>{t("account.theme")}</MenuLabel>
          <MenuRadioGroup
            value={preference}
            onValueChange={(next: ThemePreference) => setPreference(next)}
          >
            {THEMES.map((theme) => (
              <MenuRadioItem
                key={theme.value}
                value={theme.value}
                icon={theme.icon}
              >
                {t(theme.labelKey)}
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuGroup>
        <MenuSeparator />
        <MenuItem icon={<LogOut size={13} />} onClick={onLogout}>
          {t("account.logout")}
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}
