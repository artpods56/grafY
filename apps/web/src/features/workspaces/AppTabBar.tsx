"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { LayoutGrid, Library } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

import {
  workspaceLibraryPath,
  workspaceProjectsPath,
} from "@/features/workbench/routes";
import { t } from "@/lib/i18n";
import { breakpoints } from "@/lib/stylex/breakpoints.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

const s = stylex.create({
  bar: {
    position: "fixed",
    zIndex: 40,
    insetInline: 0,
    bottom: 0,
    height: "calc(56px + env(safe-area-inset-bottom))",
    paddingBottom: "env(safe-area-inset-bottom)",
    display: { default: "none", [breakpoints.compact]: "grid" },
    gridTemplateColumns: "1fr 1fr",
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: tokens.colorDivider,
    backgroundColor: tokens.colorSurface,
  },
  tab: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: "2px",
    minHeight: "44px",
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
    fontWeight: 560,
    textDecoration: "none",
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
    outlineOffset: "-2px",
  },
  active: { color: tokens.colorAccent },
});

/**
 * The compact Workspace frame's tab bar (W1): Projects · Library. It holds
 * destinations only; the Project frame has its own tab bar.
 */
export function AppTabBar({ workspaceSlug }: { workspaceSlug: string }) {
  const pathname = usePathname() ?? "";
  const tabs = [
    {
      href: workspaceProjectsPath(workspaceSlug),
      label: t("projects.title"),
      icon: LayoutGrid,
    },
    {
      href: workspaceLibraryPath(workspaceSlug),
      label: t("library.title"),
      icon: Library,
    },
  ];
  return (
    <nav aria-label={t("app.tabs")} {...stylex.props(s.bar)}>
      {tabs.map(({ href, label, icon: Icon }) => {
        const active = pathname === href || pathname === `${href}/`;
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            {...stylex.props(s.tab, active && s.active)}
          >
            <Icon size={20} aria-hidden="true" />
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
