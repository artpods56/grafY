"use client";

import * as React from "react";

import type {
  ProjectRoomPresenceStore,
  ProjectRoomStatus,
} from "../collaboration";
import type { CellCardModel } from "../cell-canvas/cell-model";
import type { WorkbenchCommands } from "./commands/useWorkbenchCommands";
import { PresenceCorner } from "./presence/PresenceCorner";
import { ProjectBar, type ProjectBarProps } from "./project-bar/ProjectBar";
import { syncStatus } from "./project-bar/sync-status-model";
import type { GraphMenuModel } from "./project-bar/use-graph-menu";
import { ViewBar } from "./project-bar/ViewBar";
import { RunButton } from "./run/RunButton";
import type {
  RunButtonModel,
  RunInstanceFacts,
  RunStepFacts,
} from "./run/run-button-model";
import { runFreshness, type SavedCause } from "./run/run-freshness-model";
import { RunProgressLine } from "./run/RunProgressLine";
import {
  selectProjectBarChrome,
  selectStagePresence,
  type StageChromeStore,
} from "./stage/stage-chrome-store";
import type { SavedPresentationView } from "./stage/stage-views-adapter";
import { useStageChromeSelector } from "./stage/useStageChromeStore";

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

export interface WorkbenchProjectBarProps {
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
