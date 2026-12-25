"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { LayoutGrid, Plus } from "lucide-react";

import {
  Menu,
  MenuContent,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRow,
  MenuRowActions,
  MenuSeparator,
  MenuTrigger,
} from "@/components/ui/menu";
import { t } from "@/lib/i18n";

import { CrumbChevron } from "./CrumbChevron";
import {
  ProjectActionItems,
  type OpenProjectActions,
} from "./ProjectActionItems";
import { projectBarStyles as s } from "./project-bar.styles";
import type { RecentProject } from "./WorkspaceCrumbMenu";

const CURRENT = "current";

export interface ProjectSwitcherMenuProps {
  readonly projectName: string;
  /** The Workspace's other Projects, newest first. */
  readonly recent: readonly RecentProject[];
  readonly newProjectHref: string;
  readonly allProjectsHref: string;
  /** Leaves the Project through the leave guard. */
  readonly onNavigate: (href: string) => void;
  readonly canRename: boolean;
  /** Renames the open Project (the bar's dialog). */
  readonly onRename: () => void;
  readonly onCopyLink: (() => void) | null;
  readonly onExport: (() => void) | null;
  /** The saved Project's actions; absent for a draft. */
  readonly actions: OpenProjectActions | null;
  /** Present on a draft only: saves it now. */
  readonly onSaveDraft?: (() => void) | null;
  readonly canSaveDraft?: boolean;
}

/**
 * The Project crumb (`› Parish registers`): this Project ticked, the
 * Workspace's other recent Projects, then New project and All projects….
 * Every row carries its Project's actions behind a ⋯ that shows on hover, so
 * a Project can be renamed or deleted without opening it (§4 F1, F2).
 */
export function ProjectSwitcherMenu({
  projectName,
  recent,
  newProjectHref,
  allProjectsHref,
  onNavigate,
  canRename,
  onRename,
  onCopyLink,
  onExport,
  actions,
  onSaveDraft = null,
  canSaveDraft = false,
}: ProjectSwitcherMenuProps) {
  const [open, setOpen] = React.useState(false);
  const label = t("project.switcher.label", { name: projectName });
  const rowActionsLabel = (name: string) => t("project.row.actions", { name });
  return (
    <Menu open={open} onOpenChange={setOpen}>
      <MenuTrigger
        aria-label={label}
        title={projectName}
        {...stylex.props(s.trigger, s.touch)}
      >
        <CrumbChevron open={open} />
        <span {...stylex.props(s.name)}>{projectName}</span>
      </MenuTrigger>
      <MenuContent aria-label={label}>
        <MenuRadioGroup
          value={CURRENT}
          onValueChange={(value: unknown) => {
            const next = recent.find((project) => project.id === value);
            if (next) onNavigate(next.href);
          }}
        >
          <MenuRow>
            <MenuRadioItem value={CURRENT} xstyle={s.rowItem}>
              {projectName}
            </MenuRadioItem>
            <MenuRowActions label={rowActionsLabel(projectName)}>
              <ProjectActionItems
                open
                canRename={canRename}
                onRename={onRename}
                onCopyLink={onCopyLink}
                onExport={onExport}
                actions={actions}
                onSaveDraft={onSaveDraft}
                canSaveDraft={canSaveDraft}
              />
            </MenuRowActions>
          </MenuRow>
          {recent.map((project) => (
            <MenuRow key={project.id}>
              <MenuRadioItem value={project.id} xstyle={s.rowItem}>
                {project.name}
              </MenuRadioItem>
              {actions ? (
                <MenuRowActions label={rowActionsLabel(project.name)}>
                  <ProjectActionItems
                    open={false}
                    canRename={actions.permissions.canEdit}
                    onRename={() => actions.actOn("rename", project.id)}
                    onCopyLink={null}
                    onExport={() => actions.actOn("export", project.id)}
                    actions={{
                      ...actions,
                      act: (action) => actions.actOn(action, project.id),
                      archived: actions.archivedOf(project.id),
                    }}
                  />
                </MenuRowActions>
              ) : null}
            </MenuRow>
          ))}
        </MenuRadioGroup>
        <MenuSeparator />
        <MenuItem
          icon={<Plus size={13} />}
          onClick={() => onNavigate(newProjectHref)}
        >
          {t("projects.new")}
        </MenuItem>
        <MenuItem
          icon={<LayoutGrid size={13} />}
          onClick={() => onNavigate(allProjectsHref)}
        >
          {t("project.switcher.all")}
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}
