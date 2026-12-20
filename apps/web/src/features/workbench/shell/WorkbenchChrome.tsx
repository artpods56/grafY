"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import type { NodeRegistry, NodeSpec } from "@/lib/api";
import { t } from "@/lib/i18n";

import type { XYPosition } from "../authoring/types";
import type { CellCardModel } from "../cell-canvas/cell-model";
import type { ContextualDiscoverySession } from "../cell-canvas/ContextualNodeDiscovery";
import type {
  ProjectRoomPresenceStore,
  ProjectRoomStatus,
} from "../collaboration";
import { ActivityBar } from "./activity-bar/ActivityBar";
import { CanvasActionSheet } from "./canvas-menu/CanvasActionSheet";
import { CanvasContextMenu } from "./canvas-menu/CanvasContextMenu";
import type { CanvasMenuRequest } from "./canvas-menu/canvas-menu-target";
import type { CommandId } from "./commands/registry";
import type { WorkbenchCommands } from "./commands/useWorkbenchCommands";
import { CompactTabBar } from "./compact/CompactTabBar";
import { SelectionActionBar } from "./compact/SelectionActionBar";
import { compactStyles } from "./compact/compact.styles";
import { DialogHost, type DialogHostProps } from "./dialogs/DialogHost";
import { PanelHost } from "./panels/PanelHost";
import type { PanelContext } from "./panels/panel-module";
import type { WorkbenchPanelState } from "./panels/panel-state";
import type { PanelView } from "./panels/panel-views";
import { PresenceCorner } from "./presence/PresenceCorner";
import { ProjectBar, type ProjectBarProps } from "./project-bar/ProjectBar";
import { syncStatus } from "./project-bar/sync-status-model";
import type { GraphMenuModel } from "./project-bar/use-graph-menu";
import { ViewBar } from "./project-bar/ViewBar";
import type { ProjectViewNavigation } from "./project-views";
import { RunButton } from "./run/RunButton";
import type {
  RunButtonModel,
  RunInstanceFacts,
  RunStepFacts,
} from "./run/run-button-model";
import { runFreshness, type SavedCause } from "./run/run-freshness-model";
import { RunProgressLine } from "./run/RunProgressLine";
import { RunStrip } from "./run/RunStrip";
import type { ShellUiState } from "./session/shell-ui-reducer";
import {
  selectCanvasMenu,
  selectCanvasUpload,
  selectLibraryInsertAt,
  selectLibraryOpen,
  selectPendingConnectionRoute,
  selectPendingFolderDrop,
  type ShellUiStore,
} from "./session/shell-ui-store";
import { useShellUiSelector } from "./session/useShellUiStore";
import {
  selectProjectBarChrome,
  selectStagePresence,
  type StageChromeStore,
} from "./stage/stage-chrome-store";
import type { SavedPresentationView } from "./stage/stage-views-adapter";
import { useStageChromeSelector } from "./stage/useStageChromeStore";

type WorkbenchShellUiStore = ShellUiStore<
  ContextualDiscoverySession,
  CanvasMenuRequest
>;

const selectIsUploading = (state: ShellUiState<unknown, unknown>): boolean =>
  state.canvasUpload !== null;

const selectNoUpload = (): string | null => null;

export interface CanvasPresenceCornerProps {
  readonly stageChrome: StageChromeStore;
  readonly openGraphId: string | null;
  readonly graphMenu: GraphMenuModel;
  readonly presenceCards: readonly CellCardModel[];
  readonly savedViews: readonly SavedPresentationView[];
  readonly compact: boolean;
}

/**
 * Canvas presence corner subscribed solely to `StageChromeStore`'s presence
 * slice so presence roster/follow changes never re-render `WorkbenchBody`.
 */
export function CanvasPresenceCorner({
  stageChrome,
  openGraphId,
  graphMenu,
  presenceCards,
  savedViews,
  compact,
}: CanvasPresenceCornerProps) {
  const presence = useStageChromeSelector(stageChrome, selectStagePresence);
  return (
    <PresenceCorner
      presence={presence}
      openGraphId={openGraphId}
      graphName={(graphId) =>
        graphMenu.graphs.find((graph) => graph.id === graphId)?.name ?? null
      }
      nodeName={(nodeId) =>
        presenceCards.find((card) => card.id === nodeId)?.title ?? null
      }
      viewTitle={(viewId) =>
        savedViews.find((view) => view.id === viewId)?.title ?? null
      }
      switchBlocked={graphMenu.blockedReason}
      compact={compact}
    />
  );
}

export interface WorkbenchProjectBarProps extends ProjectViewNavigation {
  readonly stageChrome: StageChromeStore;
  readonly projectId: string | null;
  readonly openGraphId: string | null;
  readonly homeHref: string;
  readonly crumb: ProjectBarProps["crumb"];
  readonly projectName: string;
  readonly canRename: boolean;
  readonly onRename: (name: string) => void;
  readonly onCopyLink: (() => void) | null;
  readonly onExport: (() => void) | null;
  readonly projectActions: ProjectBarProps["projectActions"];
  readonly graphMenu: GraphMenuModel;
  readonly saving: boolean;
  readonly canEditProject: boolean;
  readonly roomStatus: ProjectRoomStatus;
  readonly pendingCommandCount: number;
  readonly hasPendingCommands: boolean;
  readonly presenceStore: ProjectRoomPresenceStore;
  readonly presenceCards: readonly CellCardModel[];
  readonly savedViews: readonly SavedPresentationView[];
  readonly onNavigate: (href: string) => void;
  readonly compact: boolean;
  readonly projectSheetOpen: boolean;
  readonly onOpenProjectSheet: () => void;
  readonly runModel: RunButtonModel;
  readonly allRunModel?: RunButtonModel;
  readonly onRunAll?: () => void;
  readonly runSteps: readonly RunStepFacts[];
  readonly runStates: Readonly<Record<string, RunInstanceFacts>>;
  readonly expensiveSteps: ReadonlySet<string>;
  readonly savedStale: ReadonlyMap<string, SavedCause>;
  readonly commands: WorkbenchCommands;
  readonly onShowStep: (nodeId: string) => void;
  readonly onShowRuns: () => void;
}

/**
 * Project bar subscribed solely to `StageChromeStore`'s project-bar slice so
 * unsaved decision counts, saved-view chrome, Stage freshness panes, and Stage
 * presence bar updates re-render only the bar — never `WorkbenchBody` or the
 * canvas.
 */
export function WorkbenchProjectBar({
  projectViews,
  onOpenProjectView,
  onCopyUseLink,
  stageChrome,
  projectId,
  openGraphId,
  homeHref,
  crumb,
  projectName,
  canRename,
  onRename,
  onCopyLink,
  onExport,
  projectActions,
  graphMenu,
  saving,
  canEditProject,
  roomStatus,
  pendingCommandCount,
  hasPendingCommands,
  presenceStore,
  presenceCards,
  savedViews,
  onNavigate,
  compact,
  projectSheetOpen,
  onOpenProjectSheet,
  runModel,
  allRunModel,
  onRunAll,
  runSteps,
  runStates,
  expensiveSteps,
  savedStale,
  commands,
  onShowStep,
  onShowRuns,
}: WorkbenchProjectBarProps) {
  const chrome = useStageChromeSelector(stageChrome, selectProjectBarChrome);
  const { actions } = stageChrome;
  const activeViewTitle = chrome.stageOpen
    ? savedViews.find((view) => view.id === chrome.activeSavedViewId)?.title ||
      chrome.suggestedSaveTitle ||
      t("mode.view")
    : null;

  const projectSyncStatus = syncStatus({
    draft: projectId === null,
    saving,
    viewer: projectId !== null && !canEditProject,
    roomStatus,
    pendingCount: pendingCommandCount,
    hasPending: hasPendingCommands,
    unsavedDecisions: chrome.unsavedDecisionCount,
  });

  // In a View, Run reads as what is out of date (#454), naming the open panes
  // whose result it is first.
  const freshness = chrome.stageOpen
    ? runFreshness({
        run: runModel,
        steps: runSteps,
        states: runStates,
        expensive: expensiveSteps,
        panes: chrome.freshnessPanes,
        saved: savedStale,
      })
    : null;

  return (
    <ProjectBar
      homeHref={homeHref}
      crumb={crumb}
      projectName={projectName}
      canRename={canRename}
      onRename={onRename}
      onCopyLink={onCopyLink}
      onExport={onExport}
      projectActions={projectActions}
      graphMenu={graphMenu}
      activeViewTitle={activeViewTitle}
      sync={projectSyncStatus}
      // On the canvas its own corner shows who is here; Review covers that.
      presenceStore={
        projectId !== null && chrome.stageOpen ? presenceStore : null
      }
      // While the Stage is open, the bar carries the presence UI instead:
      // the roster to follow or switch targets, and Take over when following
      // a shared View session.
      presenceBar={
        projectId !== null && chrome.stageOpen
          ? {
              presence: chrome.presence,
              openGraphId,
              graphName: (graphId) =>
                graphMenu.graphs.find((graph) => graph.id === graphId)?.name ??
                null,
              nodeName: (nodeId) =>
                presenceCards.find((card) => card.id === nodeId)?.title ?? null,
              viewTitle: (viewId) =>
                savedViews.find((view) => view.id === viewId)?.title ?? null,
              switchBlocked: graphMenu.blockedReason,
              onClearInspection: chrome.observationLocal
                ? actions.clearInspection
                : null,
              onTakeOver: chrome.observationFollowing
                ? chrome.presence.stop
                : null,
            }
          : null
      }
      onNavigate={onNavigate}
      compact={compact}
      projectSheetOpen={projectSheetOpen}
      onOpenProjectSheet={onOpenProjectSheet}
      modeSwitch={
        compact ? null : (
          <ViewBar
            graphMenu={graphMenu}
            projectViews={projectViews}
            openGraphId={openGraphId}
            switchBlocked={graphMenu.blockedReason}
            openInUse={!canEditProject}
            onOpenProjectView={onOpenProjectView}
            onCopyUseLink={onCopyUseLink}
            savedViews={savedViews}
            activeSavedViewId={chrome.activeSavedViewId}
            stageOpen={chrome.stageOpen}
            activeViewDirty={chrome.activeViewDirty}
            canEdit={chrome.canEditViews}
            canSaveCurrent={chrome.canSaveCurrent}
            suggestedSaveTitle={chrome.suggestedSaveTitle}
            onSelectCanvas={() => {
              if (chrome.stageOpen) actions.leaveReview();
            }}
            onSelectAdHocView={() => {
              if (!chrome.stageOpen) actions.openStageDefault();
            }}
            onSelectSavedView={actions.selectSavedView}
            onSaveNewView={actions.saveNewView}
            onUpdateActiveView={actions.updateActiveView}
            onResetActiveView={actions.resetActiveView}
            onRenameView={actions.renameView}
            onDuplicateView={actions.duplicateView}
            onDeleteView={actions.deleteView}
            onNewBlankView={actions.newBlankView}
          />
        )
      }
      run={
        <RunButton
          model={runModel}
          allRunModel={allRunModel}
          onRunAll={onRunAll}
          freshness={freshness}
          compact={compact}
          commands={commands}
          onRun={() => commands.run("run.outOfDate")}
          onStop={() => commands.run("run.stop")}
          onShowStep={onShowStep}
          onShowRuns={onShowRuns}
        />
      }
      progress={
        compact ? null : <RunProgressLine progress={runModel.progress} />
      }
    />
  );
}

export interface WorkbenchActivityBarProps {
  readonly shellUiStore: WorkbenchShellUiStore;
  readonly open: boolean;
  readonly view: PanelView;
  readonly onToggleView: (view: PanelView) => void;
  readonly running: boolean;
  readonly attention: number;
  readonly onShortcuts: () => void;
  readonly onOpenReports: (() => void) | undefined;
  readonly helpExtraItems: React.ComponentProps<
    typeof ActivityBar
  >["helpExtraItems"];
  readonly onOpenSettings: () => void;
  readonly invitationCount: number;
  readonly account: React.ComponentProps<typeof ActivityBar>["account"];
}

/** Subscribes solely to the boolean upload badge so upload progress ticks never re-render WorkbenchBody. */
export function WorkbenchActivityBar({
  shellUiStore,
  open,
  view,
  onToggleView,
  running,
  attention,
  onShortcuts,
  onOpenReports,
  helpExtraItems,
  onOpenSettings,
  invitationCount,
  account,
}: WorkbenchActivityBarProps) {
  const uploading = useShellUiSelector(shellUiStore, selectIsUploading);
  return (
    <ActivityBar
      open={open}
      view={view}
      onToggleView={onToggleView}
      badgeState={{ running, attention, uploading }}
      onShortcuts={onShortcuts}
      onOpenReports={onOpenReports}
      helpExtraItems={helpExtraItems}
      onOpenSettings={onOpenSettings}
      invitationCount={invitationCount}
      account={account}
    />
  );
}

export interface WorkbenchBottomBarProps {
  readonly shellUiStore: WorkbenchShellUiStore;
  readonly holding: boolean;
  readonly commands: WorkbenchCommands;
  readonly heldCardName: string | null;
  readonly onMore: (ids: readonly CommandId[]) => void;
  readonly panelOpen: boolean;
  readonly panelView: PanelView;
  readonly onToggleView: (view: PanelView) => void;
  readonly onAdd: (() => void) | undefined;
  readonly addOpen: boolean;
  readonly onReview: () => void;
  readonly running: boolean;
  readonly attention: number;
  readonly workingStep: string | null;
  readonly runProgress: RunButtonModel["progress"];
  readonly stopping: boolean;
  readonly onStopRun: () => void;
}

/** Compact bottom bar subscribed solely to the boolean upload badge. */
export function WorkbenchBottomBar({
  shellUiStore,
  holding,
  commands,
  heldCardName,
  onMore,
  panelOpen,
  panelView,
  onToggleView,
  onAdd,
  addOpen,
  onReview,
  running,
  attention,
  workingStep,
  runProgress,
  stopping,
  onStopRun,
}: WorkbenchBottomBarProps) {
  const uploading = useShellUiSelector(shellUiStore, selectIsUploading);
  const runStrip = runProgress ? (
    <div {...stylex.props(compactStyles.runStrip)}>
      <RunStrip
        workingStep={workingStep}
        progress={runProgress}
        stopping={stopping}
        onStop={onStopRun}
      />
    </div>
  ) : null;

  return (
    <>
      {holding ? null : runStrip}
      {holding ? (
        <SelectionActionBar
          commands={commands}
          name={heldCardName}
          onMore={onMore}
        />
      ) : (
        <CompactTabBar
          open={panelOpen}
          view={panelView}
          onToggleView={onToggleView}
          onAdd={onAdd}
          addOpen={addOpen}
          onReview={onReview}
          badgeState={{ running, attention, uploading }}
        />
      )}
    </>
  );
}

export interface WorkbenchPanelHostProps {
  readonly shellUiStore: WorkbenchShellUiStore;
  readonly panel: WorkbenchPanelState;
  readonly context: PanelContext;
}

/**
 * Subscribes to `canvasUpload` only while the Files panel is open, so upload
 * progress ticks never re-render `WorkbenchBody` or non-Files panels.
 */
export function WorkbenchPanelHost({
  shellUiStore,
  panel,
  context,
}: WorkbenchPanelHostProps) {
  const filesVisible = panel.open && panel.view === "files";
  const canvasUpload = useShellUiSelector(
    shellUiStore,
    filesVisible ? selectCanvasUpload : selectNoUpload,
  );
  const resolvedContext = React.useMemo<PanelContext>(() => {
    if (!context.files || canvasUpload === context.files.uploading) {
      return context;
    }
    return {
      ...context,
      files: {
        ...context.files,
        uploading: canvasUpload,
      },
    };
  }, [canvasUpload, context]);
  return <PanelHost panel={panel} context={resolvedContext} />;
}

export interface WorkbenchCanvasMenusProps {
  readonly shellUiStore: WorkbenchShellUiStore;
  readonly commands: WorkbenchCommands;
  readonly registry: NodeRegistry | null;
  readonly activeGraphId: string | null;
  readonly screenToCanvasPoint: (point: XYPosition) => XYPosition | undefined;
  readonly onAddNode: (spec: NodeSpec, at?: XYPosition) => void;
}

/**
 * Sibling of the canvas region inside `WorkbenchLayout`, subscribed solely to
 * `selectCanvasMenu` so opening/closing right-click menus or touch action
 * sheets causes zero rerenders of `WorkbenchBody`, `CanvasHost`, or `Stage`.
 */
export function WorkbenchCanvasMenus({
  shellUiStore,
  commands,
  registry,
  activeGraphId,
  screenToCanvasPoint,
  onAddNode,
}: WorkbenchCanvasMenusProps) {
  const canvasMenu = useShellUiSelector(shellUiStore, selectCanvasMenu);
  const canvasMenuPoint = canvasMenu
    ? (screenToCanvasPoint(canvasMenu.point) ?? null)
    : null;
  const { closeContextMenu } = shellUiStore.actions;

  return (
    <>
      <CanvasContextMenu
        request={canvasMenu?.touch ? null : canvasMenu}
        commands={commands}
        registry={registry}
        activeGraphId={activeGraphId}
        at={canvasMenuPoint}
        onAddNode={onAddNode}
        onClose={closeContextMenu}
      />
      <CanvasActionSheet
        request={canvasMenu?.touch ? canvasMenu : null}
        commands={commands}
        at={canvasMenuPoint}
        onClose={closeContextMenu}
      />
    </>
  );
}

export interface WorkbenchDialogHostProps extends Omit<
  DialogHostProps,
  | "libraryOpen"
  | "onLibraryOpenChange"
  | "folderDrop"
  | "onCloseFolderDrop"
  | "pendingConnectionRoute"
  | "onCloseConnectionRoute"
> {
  readonly shellUiStore: WorkbenchShellUiStore;
}

/**
 * Sibling of the canvas region inside `WorkbenchLayout`, subscribed solely to
 * the dialog slices of `ShellUiStore` (`libraryOpen`, `libraryInsertAt`,
 * `pendingFolderDrop`, `pendingConnectionRoute`).
 */
export function WorkbenchDialogHost({
  shellUiStore,
  ...rest
}: WorkbenchDialogHostProps) {
  const libraryOpen = useShellUiSelector(shellUiStore, selectLibraryOpen);
  const libraryInsertAt = useShellUiSelector(
    shellUiStore,
    selectLibraryInsertAt,
  );
  const pendingFolderDrop = useShellUiSelector(
    shellUiStore,
    selectPendingFolderDrop,
  );
  const pendingConnectionRoute = useShellUiSelector(
    shellUiStore,
    selectPendingConnectionRoute,
  );
  const { setLibraryOpen, setPendingFolderDrop, setPendingConnectionRoute } =
    shellUiStore.actions;

  return (
    <DialogHost
      {...rest}
      libraryOpen={libraryOpen}
      onLibraryOpenChange={(open) => setLibraryOpen(open, libraryInsertAt)}
      folderDrop={pendingFolderDrop?.drop ?? null}
      onCloseFolderDrop={() => setPendingFolderDrop(null)}
      pendingConnectionRoute={pendingConnectionRoute}
      onCloseConnectionRoute={() => setPendingConnectionRoute(null)}
    />
  );
}
