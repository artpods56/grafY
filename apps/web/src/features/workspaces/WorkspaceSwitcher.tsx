"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronsUpDown, Users, UsersRound, Workflow } from "lucide-react";
import { useRouter } from "next/navigation";

import {
  Menu,
  MenuContent,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
  type MenuContentProps,
} from "@/components/ui/menu";
import type { Workspace } from "@/lib/api";
import { t } from "@/lib/i18n";
import { breakpoints } from "@/lib/stylex/breakpoints.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

import {
  workspaceProjectsPath,
  type SettingsSectionId,
} from "./settings-overlay/settings-sections";
import { workspaceSelectorLabel } from "./workspace-context";

const s = stylex.create({
  trigger: {
    width: "100%",
    minWidth: 0,
    height: { default: "34px", [breakpoints.coarse]: "44px" },
    display: "flex",
    alignItems: "center",
    gap: "8px",
    paddingInlineStart: "11px",
    paddingInlineEnd: "7px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: {
      default: tokens.colorBorder,
      ":hover": tokens.colorBorderStrong,
      ":is([data-popup-open])": tokens.colorBorderStrong,
    },
    borderRadius: tokens.radiusMd,
    backgroundColor: {
      default: tokens.colorSurface,
      ":hover": tokens.colorHover,
      ":is([data-popup-open])": tokens.colorHover,
    },
    color: tokens.colorText,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: tokens.fontSizeMd,
    fontWeight: 500,
    textAlign: "start",
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
    outlineOffset: "-2px",
  },
  /** The collapsed rail: the mark only, as wide as a rail row. */
  triggerCollapsed: {
    justifyContent: "center",
    paddingInline: 0,
    borderColor: "transparent",
    backgroundColor: {
      default: "transparent",
      ":hover": tokens.colorHover,
      ":is([data-popup-open])": tokens.colorHover,
    },
  },
  /** The phone app header: a compact pill that shrinks before the icons do. */
  triggerHeader: {
    width: "auto",
    maxWidth: "100%",
    height: "44px",
    borderColor: "transparent",
    backgroundColor: {
      default: "transparent",
      ":hover": tokens.colorHover,
      ":is([data-popup-open])": tokens.colorHover,
    },
  },
  mark: { flexShrink: 0, color: tokens.colorMuted },
  name: {
    flex: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: tokens.colorTextEmphasis,
  },
  chevron: { flexShrink: 0, color: tokens.colorSubtle },
  menu: { minWidth: "max(var(--anchor-width), 200px)" },
});

/**
 * The Workspace switcher (W2): a radio list of Workspaces (the personal one is
 * "Personal" everywhere), then "Teams…", which opens Settings › Teams.
 * Choosing a Workspace goes to its Projects.
 */
export function WorkspaceSwitcher({
  workspaces,
  selected,
  variant = "rail",
  collapsed = false,
  onOpenSettings,
  side = "bottom",
}: {
  workspaces: readonly Workspace[];
  selected: Workspace | undefined;
  variant?: "rail" | "header";
  /** The collapsed rail draws the mark only. */
  collapsed?: boolean;
  /** Opens Settings at a section; without it "Teams…" navigates to a Settings link. */
  onOpenSettings: (section: SettingsSectionId) => void;
  side?: MenuContentProps["side"];
}) {
  const router = useRouter();
  const label = workspaceSelectorLabel(selected);
  const choose = (slug: string) => {
    if (slug === selected?.slug) return;
    router.push(workspaceProjectsPath(slug));
  };
  return (
    <Menu>
      <MenuTrigger
        aria-label={t("workspace.switcher.label")}
        title={label}
        {...stylex.props(
          s.trigger,
          variant === "header" && s.triggerHeader,
          collapsed && s.triggerCollapsed,
        )}
      >
        {selected?.kind === "shared" ? (
          <Users size={15} aria-hidden="true" {...stylex.props(s.mark)} />
        ) : (
          <Workflow size={15} aria-hidden="true" {...stylex.props(s.mark)} />
        )}
        {collapsed ? null : (
          <>
            <span {...stylex.props(s.name)}>{label}</span>
            <ChevronsUpDown
              size={12}
              aria-hidden="true"
              {...stylex.props(s.chevron)}
            />
          </>
        )}
      </MenuTrigger>
      <MenuContent side={side} xstyle={s.menu}>
        <MenuRadioGroup value={selected?.slug ?? ""} onValueChange={choose}>
          {workspaces.map((workspace) => (
            <MenuRadioItem
              key={workspace.id}
              value={workspace.slug}
              icon={
                workspace.kind === "personal" ? (
                  <Workflow size={14} />
                ) : (
                  <Users size={14} />
                )
              }
              closeOnClick
            >
              {workspaceSelectorLabel(workspace)}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
        <MenuSeparator />
        <MenuItem
          icon={<UsersRound size={14} />}
          onClick={() => onOpenSettings("teams")}
        >
          {t("workspace.switcher.teams")}
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}
