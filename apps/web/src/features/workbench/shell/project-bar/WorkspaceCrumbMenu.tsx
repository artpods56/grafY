"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronDown, ChevronRight, LayoutGrid, Users } from "lucide-react";

import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "@/components/ui/menu";
import type { Workspace } from "@/lib/api";
import { t } from "@/lib/i18n";

import { projectBarStyles as s } from "./project-bar.styles";

/** A Project the crumb menu lists under Recent. */
export interface RecentProject {
  readonly id: string;
  readonly name: string;
  readonly href: string;
}

export interface WorkspaceCrumbMenuProps {
  readonly workspace: Pick<Workspace, "id" | "slug" | "name" | "kind">;
  readonly workspaces: readonly Pick<
    Workspace,
    "id" | "slug" | "name" | "kind"
  >[];
  /** The five most recent Projects of this Workspace, newest first. */
  readonly recent: readonly RecentProject[];
  readonly projectsHref: (slug: string) => string;
  /** Opens Settings › Teams over the Project. */
  readonly onOpenTeams: () => void;
  /** Leaves the Project through the leave guard. */
  readonly onNavigate: (href: string) => void;
}

/** "Personal" for the personal Workspace, else its name. */
export function workspaceCrumbLabel(
  workspace: Pick<Workspace, "name" | "kind">,
): string {
  return workspace.kind === "personal"
    ? t("workspace.personal")
    : workspace.name;
}

/**
 * The Workspace crumb (`Personal ▾`), shown from 1280px: All projects ·
 * Recent (5) · Workspaces (radio) · Teams… (§4 F1).
 */
export function WorkspaceCrumbMenu({
  workspace,
  workspaces,
  recent,
  projectsHref,
  onOpenTeams,
  onNavigate,
}: WorkspaceCrumbMenuProps) {
  const label = workspaceCrumbLabel(workspace);
  return (
    <span {...stylex.props(s.crumb)}>
      <Menu>
        <MenuTrigger
          aria-label={t("project.crumb.label", { name: label })}
          {...stylex.props(s.trigger, s.touch)}
        >
          <span {...stylex.props(s.truncate)}>{label}</span>
          <ChevronDown
            size={14}
            aria-hidden="true"
            {...stylex.props(s.menuCaret)}
          />
        </MenuTrigger>
        <MenuContent aria-label={t("project.crumb.label", { name: label })}>
          <MenuItem
            icon={<LayoutGrid size={13} />}
            onClick={() => onNavigate(projectsHref(workspace.slug))}
          >
            {t("project.home")}
          </MenuItem>
          {recent.length > 0 ? (
            <>
              <MenuSeparator />
              <MenuGroup>
                <MenuGroupLabel>{t("project.crumb.recent")}</MenuGroupLabel>
                {recent.slice(0, 5).map((project) => (
                  <MenuItem
                    key={project.id}
                    onClick={() => onNavigate(project.href)}
                  >
                    {project.name}
                  </MenuItem>
                ))}
              </MenuGroup>
            </>
          ) : null}
          {workspaces.length > 1 ? (
            <>
              <MenuSeparator />
              <MenuGroup>
                <MenuGroupLabel>{t("project.crumb.workspaces")}</MenuGroupLabel>
                <MenuRadioGroup
                  value={workspace.id}
                  onValueChange={(value: unknown) => {
                    const next = workspaces.find(
                      (candidate) => candidate.id === value,
                    );
                    if (next && next.id !== workspace.id) {
                      onNavigate(projectsHref(next.slug));
                    }
                  }}
                >
                  {workspaces.map((candidate) => (
                    <MenuRadioItem key={candidate.id} value={candidate.id}>
                      {workspaceCrumbLabel(candidate)}
                    </MenuRadioItem>
                  ))}
                </MenuRadioGroup>
              </MenuGroup>
            </>
          ) : null}
          <MenuSeparator />
          <MenuItem icon={<Users size={13} />} onClick={onOpenTeams}>
            {t("workspace.switcher.teams")}
          </MenuItem>
        </MenuContent>
      </Menu>
      <ChevronRight
        size={14}
        aria-hidden="true"
        {...stylex.props(s.crumbSeparator)}
      />
    </span>
  );
}
