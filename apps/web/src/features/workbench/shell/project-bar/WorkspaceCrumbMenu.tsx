"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Settings } from "lucide-react";

import {
  Menu,
  MenuContent,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "@/components/ui/menu";
import type { Workspace } from "@/lib/api";
import { t } from "@/lib/i18n";

import { CrumbChevron } from "./CrumbChevron";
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
  /** This Workspace's other Projects, newest first (eight at most). */
  readonly recent: readonly RecentProject[];
  readonly projectsHref: (slug: string) => string;
  /** Opens Settings › Teams over the Project. */
  readonly onOpenTeams: () => void;
  /** Leaves the Project through the leave guard. */
  readonly onNavigate: (href: string) => void;
  /** Shows the crumb at every width, not only from 1280px (the Workspace bar). */
  readonly alwaysShown?: boolean;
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
 * The Workspace crumb (`› Personal`), shown from 1280px: the Workspaces as a
 * radio list, then Manage… (Settings › Teams). The chevron turns down while
 * the menu is open, like every crumb in the bar (§4 F1).
 */
export function WorkspaceCrumbMenu({
  workspace,
  workspaces,
  projectsHref,
  onOpenTeams,
  onNavigate,
  alwaysShown = false,
}: WorkspaceCrumbMenuProps) {
  const [open, setOpen] = React.useState(false);
  const label = workspaceCrumbLabel(workspace);
  return (
    <span {...stylex.props(s.crumb, alwaysShown && s.crumbAlways)}>
      <Menu open={open} onOpenChange={setOpen}>
        <MenuTrigger
          aria-label={t("project.crumb.label", { name: label })}
          {...stylex.props(s.trigger, s.touch)}
        >
          <CrumbChevron open={open} />
          <span {...stylex.props(s.truncate)}>{label}</span>
        </MenuTrigger>
        <MenuContent aria-label={t("project.crumb.label", { name: label })}>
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
          <MenuSeparator />
          <MenuItem icon={<Settings size={13} />} onClick={onOpenTeams}>
            {t("project.crumb.manage")}
          </MenuItem>
        </MenuContent>
      </Menu>
    </span>
  );
}
