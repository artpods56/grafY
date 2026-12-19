"use client";

/**
 * The Stage's saved Named Views (`presentation.views`): which saved view the
 * open Stage is, whether it has unsaved changes, and the CRUD the View bar
 * runs — select, save, update, reset, rename, duplicate, delete, and a blank
 * view. Every write is one `commitArtifactViewers` the room hears, so the
 * views ride along with the artifact cards.
 *
 * Anything that takes an open review off the Stage asks first through
 * `requestLeave` (typed leave intents) or `guardDecisions`, except a view
 * whose effective decision queue matches the active queue.
 */

import { useMemo } from "react";

import { t } from "@/lib/i18n";

import type { PaneSyncMode } from "../../artifacts/artifact-interactions";
import type { ArtifactViewerCanvasState } from "../../artifacts/artifact-viewer";
import { namedResultCards } from "../../artifacts/saved-views";
import { createUuid } from "../../authoring/uuid";
import type { PaneSourceOption } from "./pane-source-options";
import { decisionQueueNodeIdOf } from "./stage-entry-model";
import type { StageView } from "./stage-types";
import type { StageSession } from "./useStageSession";
import {
  MAX_SAVED_VIEWS,
  SAVED_VIEW_ID_PREFIX,
  SAVED_VIEW_TITLE_MAX_LENGTH,
  defaultSavedViewTitle,
  isSavedViewId,
  presentationToStageView,
  savedViewHasUnsavedChanges,
  stageViewToPresentation,
  uniqueSavedViewTitle,
  type SavedPresentationView,
} from "./stage-views-adapter";

/** Structural subset of `LeaveIntent` emitted by saved-view transitions. */
export type SavedViewLeaveIntent =
  | {
      readonly kind: "openSavedView";
      readonly viewId: string;
      readonly keepsDecisionQueue: boolean;
    }
  | {
      readonly kind: "resetSavedView";
      readonly viewId: string;
      readonly keepsDecisionQueue: boolean;
    }
  | {
      readonly kind: "duplicateSavedView";
      readonly viewId: string;
      readonly keepsDecisionQueue: boolean;
    }
  | {
      readonly kind: "deleteSavedView";
      readonly viewId: string;
      readonly isActive: boolean;
    }
  | { readonly kind: "openBlankView" };

export interface UseSavedViewsInput {
  readonly stageView: StageView | null;
  readonly savedViews: readonly SavedPresentationView[];
  readonly artifactViewers: Pick<ArtifactViewerCanvasState, "nodes" | "edges">;
  /** Each pane's live sync mode, saved along with a view. */
  readonly paneModes: Readonly<Record<string, PaneSyncMode>>;
  readonly stageOptions: readonly PaneSourceOption[];
  readonly canEditProject: boolean;
  readonly localAuthoringEnabled: boolean;
  /** The decision queue the open Stage shows, if any. */
  readonly decisionQueueNodeId: string | null;
  readonly commitArtifactViewers: (
    updater: (current: ArtifactViewerCanvasState) => ArtifactViewerCanvasState,
  ) => boolean;
  readonly session: Pick<
    StageSession,
    "openSavedView" | "dismissStage" | "openSingle"
  >;
  /** Clears the empty-review marker (`setEmptyReviewGraph(null)`). */
  readonly clearEmptyReview: () => void;
  /**
   * Typed leave-intent dispatcher (`useDecisionLeave.request`). When provided,
   * every view switch/reset/duplicate/delete/blank transition routes through it
   * instead of running immediately.
   */
  readonly requestLeave?: (intent: SavedViewLeaveIntent) => void;
  /**
   * Legacy closure guard used when `requestLeave` is omitted. Defaults to
   * running `proceed` immediately.
   */
  readonly guardDecisions?: (proceed: () => void) => void;
  readonly createId?: () => string;
}

export interface SavedViewsController {
  /** The saved view the open Stage came from, or null for an ad-hoc view. */
  readonly activeSavedView: SavedPresentationView | null;
  readonly activeViewDirty: boolean;
  readonly canEditViews: boolean;
  readonly savedViewTitles: readonly string[];
  readonly suggestedSaveTitle: string;
  readonly selectSavedView: (viewId: string) => void;
  readonly saveNewView: (title: string) => void;
  readonly updateActiveView: () => void;
  readonly resetActiveView: () => void;
  readonly renameView: (viewId: string, title: string) => void;
  readonly duplicateView: (viewId: string) => void;
  readonly duplicateViewNow: (viewId: string) => void;
  readonly deleteView: (viewId: string) => void;
  readonly deleteViewNow: (viewId: string) => void;
  readonly newBlankView: () => void;
}

export function useSavedViews(input: UseSavedViewsInput): SavedViewsController {
  const {
    stageView,
    savedViews,
    artifactViewers,
    paneModes,
    stageOptions,
    canEditProject,
    localAuthoringEnabled,
    decisionQueueNodeId,
    commitArtifactViewers,
    session,
    clearEmptyReview,
    requestLeave,
    guardDecisions = (proceed) => proceed(),
    createId = createUuid,
  } = input;
  const { openSavedView, dismissStage, openSingle } = session;
  const { nodes, edges } = artifactViewers;
  const cardForOutput = useMemo(
    () => namedResultCards({ nodes, edges }),
    [nodes, edges],
  );

  const activeSavedView =
    stageView && isSavedViewId(stageView.id)
      ? (savedViews.find((view) => view.id === stageView.id) ?? null)
      : null;
  const activeViewDirty =
    activeSavedView !== null &&
    stageView !== null &&
    savedViewHasUnsavedChanges(
      activeSavedView,
      stageView,
      paneModes,
      cardForOutput,
    );
  const canEditViews = canEditProject && localAuthoringEnabled;
  const savedViewTitles = savedViews.map((view) => view.title);
  const suggestedSaveTitle = stageView
    ? defaultSavedViewTitle(stageView, stageOptions, savedViewTitles)
    : "";

  const viewKeepsActiveDecisions = (saved: SavedPresentationView): boolean =>
    decisionQueueNodeId !== null &&
    decisionQueueNodeIdOf(presentationToStageView(saved).view) ===
      decisionQueueNodeId;

  const selectSavedView = (viewId: string) => {
    const saved = savedViews.find((view) => view.id === viewId);
    if (!saved) return;
    // The open view's own tab keeps the person's tweaks; Reset drops them.
    if (activeSavedView?.id === viewId) {
      clearEmptyReview();
      return;
    }
    const keepsDecisionQueue = viewKeepsActiveDecisions(saved);
    if (requestLeave) {
      requestLeave({
        kind: "openSavedView",
        viewId,
        keepsDecisionQueue,
      });
      return;
    }
    clearEmptyReview();
    if (keepsDecisionQueue) {
      openSavedView(saved);
    } else {
      guardDecisions(() => openSavedView(saved));
    }
  };
  const saveNewView = (title: string) => {
    if (!canEditViews || !stageView || savedViews.length >= MAX_SAVED_VIEWS)
      return;
    const saved = stageViewToPresentation(stageView, title, {
      id: `${SAVED_VIEW_ID_PREFIX}${createId()}`,
      syncModes: paneModes,
      cardForOutput,
    });
    if (!saved) return;
    const committed = commitArtifactViewers((current) => ({
      ...current,
      views: [...current.views, saved],
    }));
    if (committed) openSavedView(saved);
  };
  const updateActiveView = () => {
    if (!canEditViews || !activeSavedView || !stageView) return;
    const next = stageViewToPresentation(stageView, activeSavedView.title, {
      id: activeSavedView.id,
      syncModes: paneModes,
      cardForOutput,
    });
    if (!next) return;
    const committed = commitArtifactViewers((current) => ({
      ...current,
      views: current.views.map((view) => (view.id === next.id ? next : view)),
    }));
    // Keep an updated output pane following its new card in this session too.
    if (
      committed &&
      next.panes.some(
        (pane) =>
          pane.source.kind === "card" &&
          stageView.panes[pane.id]?.source.kind === "output",
      )
    )
      openSavedView(next);
  };
  const resetActiveView = () => {
    if (!activeSavedView) return;
    if (requestLeave) {
      requestLeave({
        kind: "resetSavedView",
        viewId: activeSavedView.id,
        keepsDecisionQueue: viewKeepsActiveDecisions(activeSavedView),
      });
      return;
    }
    openSavedView(activeSavedView);
  };
  const renameView = (viewId: string, title: string) => {
    if (!canEditViews) return;
    const trimmed = title.trim().slice(0, SAVED_VIEW_TITLE_MAX_LENGTH).trim();
    if (!trimmed) return;
    commitArtifactViewers((current) => ({
      ...current,
      views: current.views.map((view) =>
        view.id === viewId ? { ...view, title: trimmed } : view,
      ),
    }));
  };
  const duplicateViewNow = (viewId: string) => {
    if (!canEditViews) return;
    const source = savedViews.find((view) => view.id === viewId);
    if (!source || savedViews.length >= MAX_SAVED_VIEWS) return;
    const copy: SavedPresentationView = {
      ...source,
      id: `${SAVED_VIEW_ID_PREFIX}${createId()}`,
      title: uniqueSavedViewTitle(
        t("mode.views.copyTitle", { title: source.title }),
        savedViewTitles,
      ),
    };
    const committed = commitArtifactViewers((current) => ({
      ...current,
      views: [...current.views, copy],
    }));
    if (committed) {
      clearEmptyReview();
      openSavedView(copy);
    }
  };
  const duplicateView = (viewId: string) => {
    if (!canEditViews) return;
    const source = savedViews.find((view) => view.id === viewId);
    if (!source || savedViews.length >= MAX_SAVED_VIEWS) return;
    if (requestLeave) {
      requestLeave({
        kind: "duplicateSavedView",
        viewId,
        keepsDecisionQueue: viewKeepsActiveDecisions(source),
      });
      return;
    }
    duplicateViewNow(viewId);
  };
  const deleteViewNow = (viewId: string) => {
    if (!canEditViews) return;
    const committed = commitArtifactViewers((current) => ({
      ...current,
      views: current.views.filter((view) => view.id !== viewId),
    }));
    // Closing forgets the view too: a Stage reopened on a deleted view would
    // keep a `?view=` that no longer opens anything.
    if (committed && activeSavedView?.id === viewId) dismissStage();
  };
  const deleteView = (viewId: string) => {
    if (!canEditViews) return;
    if (requestLeave) {
      requestLeave({
        kind: "deleteSavedView",
        viewId,
        isActive: activeSavedView?.id === viewId,
      });
      return;
    }
    deleteViewNow(viewId);
  };
  const newBlankView = () => {
    if (requestLeave) {
      requestLeave({ kind: "openBlankView" });
      return;
    }
    guardDecisions(() => {
      clearEmptyReview();
      openSingle({ kind: "chooser" });
    });
  };

  return {
    activeSavedView,
    activeViewDirty,
    canEditViews,
    savedViewTitles,
    suggestedSaveTitle,
    selectSavedView,
    saveNewView,
    updateActiveView,
    resetActiveView,
    renameView,
    duplicateView,
    duplicateViewNow,
    deleteView,
    deleteViewNow,
    newBlankView,
  };
}
