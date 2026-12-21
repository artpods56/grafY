"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import {
  Archive,
  Bot,
  Building2,
  Copy,
  Download,
  Eye,
  FolderInput,
  History,
  Send,
  Trash2,
  FolderOpen,
  Inbox,
  Keyboard,
  Layers,
  Link,
  LogOut,
  MessageSquarePlus,
  PanelsTopLeft,
  Pencil,
  Plus,
  Settings,
  User,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { TextInput } from "@/components/ui/field";
import { Sheet } from "@/components/ui/sheet";
import { phoneTouch } from "@/components/ui/touch-target";
import { useFeedback } from "@/features/feedback/FeedbackProvider";
import type { HelpMenuExtraItem } from "@/features/workspaces/HelpMenu";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import {
  presenceLabel,
  usePresencePeople,
  type ProjectRoomPresenceStore,
} from "../../collaboration";
import { RenameDialog } from "../dialogs/RenameDialog";
import type { OpenProjectActions } from "../project-bar/ProjectActionItems";
import type { GraphMenuModel } from "../project-bar/use-graph-menu";
import {
  filterProjectViews,
  projectViewLabel,
  type ProjectViewNavigation,
} from "../project-views";
import {
  workspaceCrumbLabel,
  type WorkspaceCrumbMenuProps,
} from "../project-bar/WorkspaceCrumbMenu";
import { compactStyles as s } from "./compact.styles";
import {
  SheetGroupLabel,
  SheetRow,
  SheetRowList,
  SheetSeparator,
} from "./SheetRows";

const sheetStyles = stylex.create({
  searchWrap: {
    paddingInline: tokens.space3,
    paddingBlock: tokens.space1,
  },
  searchInput: {
    width: "100%",
  },
});

export interface ProjectSheetProps extends ProjectViewNavigation {
  readonly openInUse?: boolean;
  readonly activeSavedViewId: string | null;
  readonly activeViewDirty: boolean;
  readonly onUpdateActiveView: (() => void) | null;
  readonly onResetActiveView: () => void;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly projectName: string;
  readonly canRename: boolean;
  readonly onRename: (name: string) => void;
  /** Absent before the first save. */
  readonly graphMenu: GraphMenuModel | null;
  readonly onCopyLink: (() => void) | null;
  readonly onExport: (() => void) | null;
  /** The saved Project's actions (F2); absent for a draft. */
  readonly projectActions?: OpenProjectActions | null;
  /** Recent Projects and the Workspaces, as the wide crumb menu lists them. */
  readonly crumb: Omit<WorkspaceCrumbMenuProps, "onNavigate">;
  /** Leaves the Project through the leave guard. */
  readonly onNavigate: (href: string) => void;
  readonly presenceStore: ProjectRoomPresenceStore | null;
  readonly onOpenSettings: () => void;
  readonly onShortcuts: () => void;
  readonly onOpenReports?: () => void;
  readonly helpExtraItems?: readonly HelpMenuExtraItem[];
  readonly account: {
    readonly name: string;
    readonly email: string | null;
    readonly onLogout: () => void;
  };
}

/**
 * The project sheet (§4 F21), opened from the compact bar's title block: the
 * project menu, the Graph menu, the Workspace crumb, presence, Settings, Help
 * and Account, which the wide frame spreads over its bar and activity bar.
 * Every row closes the sheet before it acts, so a dialog it opens or a page it
 * leaves for is never under the sheet.
 */
export function ProjectSheet({
  projectViews,
  openInUse = false,
  activeSavedViewId,
  activeViewDirty,
  onUpdateActiveView,
  onResetActiveView,
  onOpenProjectView,
  onCopyUseLink,
  open,
  onOpenChange,
  projectName,
  canRename,
  onRename,
  graphMenu,
  onCopyLink,
  onExport,
  projectActions = null,
  crumb,
  onNavigate,
  presenceStore,
  onOpenSettings,
  onShortcuts,
  onOpenReports,
  helpExtraItems = [],
  account,
}: ProjectSheetProps) {
  const [renaming, setRenaming] = React.useState(false);
  const searchRef = React.useRef<HTMLInputElement>(null);
  const [viewQuery, setViewQuery] = React.useState("");
  const feedback = useFeedback();
  const act = (action: () => void) => () => {
    onOpenChange(false);
    action();
  };
  const recent = crumb.recent.slice(0, 5);
  const openGraphId = graphMenu?.openGraph?.id ?? null;
  const filteredViews = React.useMemo(
    () => filterProjectViews(projectViews, viewQuery),
    [projectViews, viewQuery],
  );

  return (
    <>
      <Sheet
        open={open}
        onOpenChange={(next) => {
          if (!next) setViewQuery("");
          onOpenChange(next);
        }}
        title={projectName}
        closeLabel={t("app.dialog.close")}
      >
        <SheetRowList>
          {canRename ? (
            <SheetRow
              icon={<Pencil size={20} />}
              label={t("project.sheet.rename")}
              onSelect={act(() => setRenaming(true))}
            />
          ) : null}
          {activeSavedViewId && openGraphId ? (
            <SheetRow
              icon={<Link size={20} />}
              label={t("mode.views.copyUseLink")}
              onSelect={act(() =>
                onCopyUseLink({
                  graphId: openGraphId,
                  viewId: activeSavedViewId,
                }),
              )}
            />
          ) : onCopyLink ? (
            <SheetRow
              icon={<Link size={20} />}
              label={t("project.menu.copyLink")}
              onSelect={act(onCopyLink)}
            />
          ) : null}
          {projectActions ? (
            <SheetRow
              icon={<History size={20} />}
              label={t("project.menu.versionHistory")}
              onSelect={act(projectActions.onVersionHistory)}
            />
          ) : null}
          {projectActions?.permissions.canDuplicate ? (
            <SheetRow
              icon={<Copy size={20} />}
              label={t("project.menu.duplicate")}
              onSelect={act(() => projectActions.act("duplicate"))}
            />
          ) : null}
          {projectActions ? (
            <SheetRow
              icon={<Send size={20} />}
              label={t("project.menu.copyToWorkspace")}
              onSelect={act(() => projectActions.act("copy"))}
            />
          ) : null}
          {onExport ? (
            <SheetRow
              icon={<Download size={20} />}
              label={t("project.menu.export")}
              onSelect={act(onExport)}
            />
          ) : null}
          {projectActions?.permissions.canEdit ? (
            <>
              <SheetRow
                icon={<FolderInput size={20} />}
                label={t("project.menu.moveToFolder")}
                onSelect={act(() => projectActions.act("move"))}
              />
              <SheetRow
                icon={<Archive size={20} />}
                label={t(
                  projectActions.archived
                    ? "projects.menu.restore"
                    : "project.menu.archive",
                )}
                onSelect={act(() => projectActions.act("archive"))}
              />
            </>
          ) : null}
          {projectActions?.permissions.canDelete ? (
            <SheetRow
              icon={<Trash2 size={20} />}
              label={t("project.menu.delete")}
              danger
              onSelect={act(() => projectActions.act("delete"))}
            />
          ) : null}

          {projectViews.length > 0 ? (
            <>
              <SheetSeparator />
              <SheetGroupLabel>{t("mode.views.label")}</SheetGroupLabel>
              {activeSavedViewId && openGraphId && !openInUse ? (
                <SheetRow
                  icon={<Eye size={20} />}
                  label={t("mode.views.openUse")}
                  disabled={activeViewDirty}
                  reason={
                    activeViewDirty
                      ? t("mode.views.saveBeforeSwitch")
                      : undefined
                  }
                  onSelect={act(() =>
                    onOpenProjectView(
                      { graphId: openGraphId, viewId: activeSavedViewId },
                      "use",
                    ),
                  )}
                />
              ) : null}
              {activeViewDirty && onUpdateActiveView ? (
                <SheetRow
                  icon={<Pencil size={20} />}
                  label={t("mode.views.update")}
                  onSelect={act(onUpdateActiveView)}
                />
              ) : null}
              {activeViewDirty ? (
                <SheetRow
                  icon={<History size={20} />}
                  label={t("mode.views.reset")}
                  onSelect={act(onResetActiveView)}
                />
              ) : null}
              {projectViews.length > 6 ? (
                <div {...stylex.props(sheetStyles.searchWrap)}>
                  <TextInput
                    type="search"
                    aria-label={t("mode.views.find")}
                    ref={searchRef}
                    placeholder={t("mode.views.findPlaceholder")}
                    value={viewQuery}
                    xstyle={[sheetStyles.searchInput, phoneTouch.on]}
                    onChange={(event) => setViewQuery(event.target.value)}
                  />
                </div>
              ) : null}
              {filteredViews.map((entry) => {
                const { graphId, viewId } = entry;
                const current =
                  graphId === openGraphId && viewId === activeSavedViewId;
                const reason = activeViewDirty
                  ? t("mode.views.saveBeforeSwitch")
                  : graphId !== openGraphId
                    ? graphMenu?.blockedReason
                    : null;
                return (
                  <SheetRow
                    key={JSON.stringify([graphId, viewId])}
                    icon={<PanelsTopLeft size={20} />}
                    label={projectViewLabel(entry, projectViews)}
                    checked={current}
                    disabled={Boolean(reason)}
                    reason={reason ?? undefined}
                    onSelect={act(() =>
                      onOpenProjectView(
                        { graphId, viewId },
                        openInUse ? "use" : "edit",
                      ),
                    )}
                  />
                );
              })}
              {filteredViews.length === 0 ? (
                <div {...stylex.props(s.note)} role="status">
                  {t("mode.views.noMatch", { query: viewQuery.trim() })}{" "}
                  <Button
                    size="sm"
                    variant="ghost"
                    xstyle={phoneTouch.on}
                    onClick={() => {
                      setViewQuery("");
                      searchRef.current?.focus();
                    }}
                  >
                    {t("projects.clearSearch")}
                  </Button>
                </div>
              ) : null}
            </>
          ) : null}
          {graphMenu ? (
            <>
              <SheetSeparator />
              <SheetGroupLabel>{t("project.sheet.graphs")}</SheetGroupLabel>
              {graphMenu.showGraphs ? (
                <SheetRow
                  icon={<Layers size={20} />}
                  label={t("graph.showGraphs")}
                  onSelect={act(graphMenu.showGraphs)}
                />
              ) : null}
              {graphMenu.showAll ? (
                <SheetRow
                  icon={<Layers size={20} />}
                  label={t("graph.showAll")}
                  onSelect={act(graphMenu.showAll)}
                />
              ) : null}
              {graphMenu.graphs.map((graph, index) => (
                <SheetRow
                  key={graph.id}
                  icon={<Layers size={20} />}
                  label={index === 0 ? t("graph.canvas") : graph.name}
                  checked={graph.id === openGraphId}
                  disabled={graph.id !== openGraphId && !graphMenu.canSwitch}
                  reason={graphMenu.blockedReason ?? undefined}
                  onSelect={act(() => {
                    if (graph.id !== openGraphId) graphMenu.switchTo(graph.id);
                  })}
                />
              ))}
              {graphMenu.backLabel ? (
                <SheetRow
                  icon={<Layers size={20} />}
                  label={graphMenu.backLabel}
                  disabled={!graphMenu.canSwitch}
                  reason={graphMenu.blockedReason ?? undefined}
                  onSelect={act(graphMenu.back)}
                />
              ) : null}
              {graphMenu.canEdit && graphMenu.graphs.length ? (
                <SheetRow
                  icon={<Plus size={20} />}
                  label={t("graph.add")}
                  disabled={!graphMenu.canSwitch}
                  reason={graphMenu.blockedReason ?? undefined}
                  onSelect={act(graphMenu.add)}
                />
              ) : null}
            </>
          ) : null}

          {recent.length > 0 ? (
            <>
              <SheetSeparator />
              <SheetGroupLabel>
                {t("project.sheet.switchProject")}
              </SheetGroupLabel>
              {recent.map((project) => (
                <SheetRow
                  key={project.id}
                  icon={<FolderOpen size={20} />}
                  label={project.name}
                  onSelect={act(() => onNavigate(project.href))}
                />
              ))}
            </>
          ) : null}

          <SheetSeparator />
          <SheetGroupLabel>{t("project.sheet.workspace")}</SheetGroupLabel>
          <SheetRow
            icon={<FolderOpen size={20} />}
            label={t("project.home")}
            onSelect={act(() =>
              onNavigate(crumb.projectsHref(crumb.workspace.slug)),
            )}
          />
          {crumb.workspaces.length > 1
            ? crumb.workspaces.map((workspace) => (
                <SheetRow
                  key={workspace.id}
                  icon={<Building2 size={20} />}
                  label={workspaceCrumbLabel(workspace)}
                  checked={workspace.id === crumb.workspace.id}
                  onSelect={act(() => {
                    if (workspace.id !== crumb.workspace.id) {
                      onNavigate(crumb.projectsHref(workspace.slug));
                    }
                  })}
                />
              ))
            : null}

          {presenceStore ? (
            <>
              <SheetSeparator />
              <SheetGroupLabel>{t("project.sheet.people")}</SheetGroupLabel>
              <People store={presenceStore} openGraphId={openGraphId} />
            </>
          ) : null}

          <SheetSeparator />
          <SheetRow
            icon={<Settings size={20} />}
            label={t("settings.open")}
            onSelect={act(onOpenSettings)}
          />
          <SheetGroupLabel>{t("help.title")}</SheetGroupLabel>
          <SheetRow
            icon={<Keyboard size={20} />}
            label={t("help.shortcuts")}
            onSelect={act(onShortcuts)}
          />
          {feedback ? (
            <SheetRow
              icon={<MessageSquarePlus size={20} />}
              label={t("help.feedback")}
              onSelect={act(() => feedback.start())}
            />
          ) : null}
          {onOpenReports ? (
            <SheetRow
              icon={<Inbox size={20} />}
              label={t("help.reports")}
              onSelect={act(onOpenReports)}
            />
          ) : null}
          {helpExtraItems.map((item) => (
            <SheetRow
              key={item.id}
              icon={item.icon}
              label={item.label}
              onSelect={act(item.onSelect)}
            />
          ))}
          <SheetGroupLabel>{t("account.menu")}</SheetGroupLabel>
          <p {...stylex.props(s.note)}>
            {account.email
              ? `${account.name} · ${account.email}`
              : account.name}
          </p>
          <SheetRow
            icon={<LogOut size={20} />}
            label={t("account.logout")}
            onSelect={act(account.onLogout)}
          />
        </SheetRowList>
      </Sheet>
      <RenameDialog
        open={renaming}
        title={t("project.rename.title")}
        label={t("project.name.label")}
        initialName={projectName}
        onRename={onRename}
        onOpenChange={setRenaming}
      />
    </>
  );
}

function People({
  store,
  openGraphId,
}: {
  store: ProjectRoomPresenceStore;
  openGraphId: string | null;
}) {
  const people = usePresencePeople(store, openGraphId);
  if (people.length === 0) {
    return <p {...stylex.props(s.note)}>{t("project.sheet.alone")}</p>;
  }
  return (
    <>
      {people.map((person) => (
        <p key={person.key} {...stylex.props(s.note)}>
          {person.kind === "agent" ? (
            <Bot size={14} aria-hidden="true" color={person.color} />
          ) : (
            <User size={14} aria-hidden="true" color={person.color} />
          )}{" "}
          {presenceLabel(person)}
        </p>
      ))}
    </>
  );
}
