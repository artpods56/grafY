"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronDown, ChevronLeft } from "lucide-react";

import { BrandIcon } from "@/components/brand";
import { NEW_PROJECT_ROUTE_ID, workbenchProjectPath } from "../../routes";
import { t } from "@/lib/i18n";

import type { ProjectRoomPresenceStore } from "../../collaboration";
import { RenameDialog } from "../dialogs/RenameDialog";
import {
  PresenceCorner,
  type PresenceCornerProps,
} from "../presence/PresenceCorner";

import { PresenceAvatars } from "./PresenceAvatars";
import type { OpenProjectActions } from "./ProjectActionItems";
import { ProjectSwitcherMenu } from "./ProjectSwitcherMenu";
import { projectBarStyles as s } from "./project-bar.styles";
import { SyncStatus } from "./SyncStatus";
import type { SyncStatus as SyncStatusValue } from "./sync-status-model";
import type { GraphMenuModel } from "./use-graph-menu";
import {
  WorkspaceCrumbMenu,
  type WorkspaceCrumbMenuProps,
} from "./WorkspaceCrumbMenu";

export interface ProjectBarProps {
  /** The Projects page, behind the grafy Y. */
  readonly homeHref: string;
  readonly crumb: Omit<WorkspaceCrumbMenuProps, "onNavigate">;
  readonly projectName: string;
  readonly canRename: boolean;
  readonly onRename: (name: string) => void;
  readonly onCopyLink: (() => void) | null;
  readonly onExport: (() => void) | null;
  /** The saved Project's actions (F2); absent for a draft. */
  readonly projectActions?: OpenProjectActions | null;
  /** Present on a draft only: saves it now. */
  readonly onSaveDraft?: (() => void) | null;
  readonly canSaveDraft?: boolean;
  /** Absent before the first save: a draft has no Graphs to choose from. */
  readonly graphMenu: GraphMenuModel | null;
  /** Stage takes the same breadcrumb position as a selected canvas graph. */
  readonly activeViewTitle?: string | null;
  readonly sync: SyncStatusValue;
  readonly presenceStore: ProjectRoomPresenceStore | null;
  /**
   * The interactive presence control for while the Stage covers the canvas's
   * own corner: the roster, Follow, and Take over when following a shared
   * View session. Set only while the Stage is open.
   */
  readonly presenceBar?: Omit<
    PresenceCornerProps,
    "variant" | "compact"
  > | null;
  /** Leaves the Project through the leave guard. */
  readonly onNavigate: (href: string) => void;
  /**
   * The compact bar (§4 F1): ‹ · title block · Run. The title block opens the
   * project sheet, which holds the menus the wide bar spreads out.
   */
  readonly compact?: boolean;
  readonly onOpenProjectSheet?: () => void;
  readonly projectSheetOpen?: boolean;
  /** Canvas and Views navigation, including the graph menu on wide screens. */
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
 * The Project frame's top bar (§4 F1, §3.4): Y All projects › Workspace ›
 * Project, followed by the Canvas/Views segmented pill. The desktop breadcrumb
 * stops cleanly at the Project; the top-right holds Sync status, presence, and
 * a transient active-run indicator only while a Run is executing.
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
  onSaveDraft = null,
  canSaveDraft = false,
  graphMenu,
  activeViewTitle = null,
  sync,
  presenceStore,
  presenceBar = null,
  onNavigate,
  compact = false,
  onOpenProjectSheet,
  projectSheetOpen = false,
  modeSwitch = null,
  run = null,
  progress = null,
}: ProjectBarProps) {
  const [renaming, setRenaming] = React.useState(false);
  const inCallable = Boolean(
    graphMenu &&
    graphMenu.openGraph &&
    graphMenu.graphs[0] &&
    graphMenu.openGraph.id !== graphMenu.graphs[0].id,
  );
  const compactContext =
    activeViewTitle ??
    (inCallable ? graphMenu?.openGraph?.name : null) ??
    t("graph.canvas");
  if (compact) {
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
            <span data-project-context="" {...stylex.props(s.titleGraph)}>
              {compactContext}
            </span>
            <span aria-hidden="true">·</span>
            <SyncStatus status={sync} />
          </span>
        </div>
        {presenceBar ? (
          <PresenceCorner variant="bar" compact {...presenceBar} />
        ) : null}
        {run ? (
          <span data-run-slot="" {...stylex.props(s.runSlot)}>
            {run}
          </span>
        ) : null}
        {progress}
      </header>
    );
  }
  return (
    <header aria-label={t("project.bar")} {...stylex.props(s.bar)}>
      <div {...stylex.props(s.crumbs)}>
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
          <BrandIcon size={24} alt="" />
        </a>
        <WorkspaceCrumbMenu {...crumb} onNavigate={onNavigate} />
        <ProjectSwitcherMenu
          projectName={projectName}
          recent={crumb.recent}
          newProjectHref={workbenchProjectPath(
            crumb.workspace.slug,
            NEW_PROJECT_ROUTE_ID,
          )}
          allProjectsHref={homeHref}
          onNavigate={onNavigate}
          canRename={canRename}
          onRename={() => setRenaming(true)}
          onCopyLink={onCopyLink}
          onExport={onExport}
          actions={projectActions}
          onSaveDraft={onSaveDraft}
          canSaveDraft={canSaveDraft}
        />
      </div>
      {modeSwitch ? (
        <span {...stylex.props(s.modeSlot)}>{modeSwitch}</span>
      ) : null}
      <span {...stylex.props(s.spacer)} />
      {run ? (
        <span data-run-slot="" {...stylex.props(s.runSlot)}>
          {run}
        </span>
      ) : null}
      <SyncStatus status={sync} />
      {presenceBar ? (
        <PresenceCorner variant="bar" compact={compact} {...presenceBar} />
      ) : presenceStore ? (
        <PresenceAvatars store={presenceStore} />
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
