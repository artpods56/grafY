"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Diamond } from "lucide-react";

import { t } from "@/lib/i18n";

import type { ProjectRoomPresenceStore } from "../../collaboration";
import { RenameDialog } from "../dialogs/RenameDialog";

import { GraphMenu } from "./GraphMenu";
import { PresenceAvatars } from "./PresenceAvatars";
import { ProjectMenu } from "./ProjectMenu";
import { ProjectNameField } from "./ProjectNameField";
import { projectBarStyles as s } from "./project-bar.styles";
import { SyncStatus } from "./SyncStatus";
import type { SyncStatus as SyncStatusValue } from "./sync-status-model";
import type { GraphMenuModel } from "./use-graph-menu";
import {
  WorkspaceCrumbMenu,
  type WorkspaceCrumbMenuProps,
} from "./WorkspaceCrumbMenu";

export interface ProjectBarProps {
  /** The Projects page, behind ◆. */
  readonly homeHref: string;
  readonly crumb: Omit<WorkspaceCrumbMenuProps, "onNavigate">;
  readonly projectName: string;
  readonly canRename: boolean;
  readonly onRename: (name: string) => void;
  readonly onCopyLink: (() => void) | null;
  readonly onExport: (() => void) | null;
  /** Absent before the first save: a draft has no Graphs to choose from. */
  readonly graphMenu: GraphMenuModel | null;
  readonly sync: SyncStatusValue;
  readonly presenceStore: ProjectRoomPresenceStore | null;
  /** Leaves the Project through the leave guard. */
  readonly onNavigate: (href: string) => void;
}

/** A plain left click, which the app routes itself; anything else is the browser's. */
function plainClick(event: React.MouseEvent): boolean {
  return (
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

/**
 * The Project frame's top bar (§4 F1, §3.4): ◆ All projects · Workspace ▾ ·
 * Project name ▾ · Graph ▾ · sync word · avatars. The mode switch arrives with
 * Review (14a) and Run with slice 08.
 */
export function ProjectBar({
  homeHref,
  crumb,
  projectName,
  canRename,
  onRename,
  onCopyLink,
  onExport,
  graphMenu,
  sync,
  presenceStore,
  onNavigate,
}: ProjectBarProps) {
  const [renaming, setRenaming] = React.useState(false);
  return (
    <header aria-label={t("project.bar")} {...stylex.props(s.bar)}>
      <a
        href={homeHref}
        aria-label={t("project.home")}
        title={t("project.home")}
        {...stylex.props(s.home)}
        onClick={(event) => {
          if (!plainClick(event)) return;
          event.preventDefault();
          onNavigate(homeHref);
        }}
      >
        <Diamond size={16} aria-hidden="true" />
      </a>
      <WorkspaceCrumbMenu {...crumb} onNavigate={onNavigate} />
      <ProjectNameField
        name={projectName}
        canRename={canRename}
        onRename={onRename}
      />
      <ProjectMenu
        canRename={canRename}
        onRename={() => setRenaming(true)}
        onCopyLink={onCopyLink}
        onExport={onExport}
      />
      {graphMenu ? <GraphMenu menu={graphMenu} /> : null}
      <span {...stylex.props(s.spacer)} />
      <SyncStatus status={sync} />
      {presenceStore ? <PresenceAvatars store={presenceStore} /> : null}
      <RenameDialog
        open={renaming}
        title={t("project.rename.title")}
        label={t("project.name.label")}
        initialName={projectName}
        onRename={onRename}
        onOpenChange={setRenaming}
      />
    </header>
  );
}
