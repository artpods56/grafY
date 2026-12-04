"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronDown, ChevronLeft, Diamond } from "lucide-react";

import { t } from "@/lib/i18n";

import type { ProjectRoomPresenceStore } from "../../collaboration";
import { RenameDialog } from "../dialogs/RenameDialog";

import { GraphMenu } from "./GraphMenu";
import { PresenceAvatars } from "./PresenceAvatars";
import { ProjectMenu, type OpenProjectActions } from "./ProjectMenu";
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
  /** The saved Project's actions (F2); absent for a draft. */
  readonly projectActions?: OpenProjectActions | null;
  /** Absent before the first save: a draft has no Graphs to choose from. */
  readonly graphMenu: GraphMenuModel | null;
  readonly sync: SyncStatusValue;
  readonly presenceStore: ProjectRoomPresenceStore | null;
  /** Leaves the Project through the leave guard. */
  readonly onNavigate: (href: string) => void;
  /**
   * The compact bar (§4 F1): ‹ · title block · Run. The title block opens the
   * project sheet, which holds the menus the wide bar spreads out.
   */
  readonly compact?: boolean;
  readonly onOpenProjectSheet?: () => void;
  readonly projectSheetOpen?: boolean;
  /** The `Canvas | Review` switch (wide only; the phone has the Review tab). */
  readonly modeSwitch?: React.ReactNode;
  /** The Run button (§7.1): right of the avatars wide, the slot compact. */
  readonly run?: React.ReactNode;
  /** The 2px progress line along the bar's bottom edge while your Run is active. */
  readonly progress?: React.ReactNode;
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
 * Project name ▾ · Graph ▾ · Canvas | Review · sync word · avatars · Run.
 */
export function ProjectBar({
  homeHref,
  crumb,
  projectName,
  canRename,
  onRename,
  onCopyLink,
  onExport,
  projectActions = null,
  graphMenu,
  sync,
  presenceStore,
  onNavigate,
  compact = false,
  onOpenProjectSheet,
  projectSheetOpen = false,
  modeSwitch = null,
  run = null,
  progress = null,
}: ProjectBarProps) {
  const [renaming, setRenaming] = React.useState(false);
  if (compact) {
    const graphName = graphMenu?.openGraph?.name ?? t("graph.main");
    return (
      <header
        aria-label={t("project.bar")}
        {...stylex.props(s.bar, s.barCompact)}
      >
        <a
          href={homeHref}
          aria-label={t("project.home")}
          {...stylex.props(s.back)}
          onClick={(event) => {
            if (!plainClick(event)) return;
            event.preventDefault();
            onNavigate(homeHref);
          }}
        >
          <ChevronLeft size={22} aria-hidden="true" />
        </a>
        {/* The whole block opens the sheet; the button is its keyboard way in. */}
        <div
          {...stylex.props(s.titleBlock)}
          onClick={(event) => {
            if (
              event.target instanceof Element &&
              event.target.closest("button")
            ) {
              return;
            }
            onOpenProjectSheet?.();
          }}
        >
          <button
            type="button"
            aria-haspopup="dialog"
            aria-expanded={projectSheetOpen}
            {...stylex.props(s.titleButton)}
            onClick={onOpenProjectSheet}
          >
            <span {...stylex.props(s.titleName)}>{projectName}</span>
            <ChevronDown
              size={14}
              aria-hidden="true"
              {...stylex.props(s.menuCaret)}
            />
          </button>
          <span {...stylex.props(s.titleMeta)}>
            <span {...stylex.props(s.titleGraph)}>{graphName}</span>
            <span aria-hidden="true">·</span>
            <SyncStatus status={sync} />
          </span>
        </div>
        <span data-run-slot="" {...stylex.props(s.runSlot)}>
          {run}
        </span>
        {progress}
      </header>
    );
  }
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
        actions={projectActions}
      />
      {graphMenu ? <GraphMenu menu={graphMenu} /> : null}
      {modeSwitch}
      <span {...stylex.props(s.spacer)} />
      <SyncStatus status={sync} />
      {presenceStore ? <PresenceAvatars store={presenceStore} /> : null}
      {run ? (
        <span data-run-slot="" {...stylex.props(s.runSlot)}>
          {run}
        </span>
      ) : null}
      {progress}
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
