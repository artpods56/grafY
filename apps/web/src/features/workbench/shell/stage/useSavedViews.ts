"use client";

/**
 * The Stage's saved Named Views (`presentation.views`): which saved view the
 * open Stage is, whether it has unsaved changes, and the CRUD the View bar
 * runs — select, save, update, reset, rename, duplicate, delete, and a blank
 * view. Every write is one `commitArtifactViewers` the room hears, so the
 * views ride along with the artifact cards.
 *
 * Anything that takes an open review off the Stage asks first through
 * `guardDecisions`, except a view that keeps the same decision queue open.
 */

import { t } from "@/lib/i18n";

import type { PaneSyncMode } from "../../artifacts/artifact-interactions";
import type { ArtifactViewerCanvasState } from "../../artifacts/artifact-viewer";
import { createUuid } from "../../authoring/uuid";
import type { PaneSourceOption } from "./pane-source-options";
import type { PaneSource, StageView } from "./stage-types";
import type { StageSession } from "./useStageSession";
import {
  MAX_SAVED_VIEWS,
  SAVED_VIEW_ID_PREFIX,
  SAVED_VIEW_TITLE_MAX_LENGTH,
  defaultSavedViewTitle,
  isSavedViewId,
  savedViewHasUnsavedChanges,
  stageViewToPresentation,
  uniqueSavedViewTitle,
  type SavedPresentationView,
} from "./stage-views-adapter";

export interface UseSavedViewsInput {
  readonly stageView: StageView | null;
  readonly savedViews: readonly SavedPresentationView[];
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
   * Runs `proceed` now when there is nothing to guard, or asks first. Defaults
   * to running it; a leave-intent guard slots in here without changing the
   * call sites.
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
  readonly deleteView: (viewId: string) => void;
  readonly newBlankView: () => void;
}

export function useSavedViews(input: UseSavedViewsInput): SavedViewsController {
  const {
    stageView,
    savedViews,
    paneModes,
    stageOptions,
    canEditProject,
    localAuthoringEnabled,
    decisionQueueNodeId,
    commitArtifactViewers,
    session,
    clearEmptyReview,
    guardDecisions = (proceed) => proceed(),
    createId = createUuid,
  } = input;
  const { openSavedView, dismissStage, openSingle } = session;

  const activeSavedView =
    stageView && isSavedViewId(stageView.id)
      ? (savedViews.find((view) => view.id === stageView.id) ?? null)
      : null;
  const activeViewDirty =
    activeSavedView !== null &&
    stageView !== null &&
    savedViewHasUnsavedChanges(activeSavedView, stageView, paneModes);
  const canEditViews = canEditProject && localAuthoringEnabled;
  const savedViewTitles = savedViews.map((view) => view.title);
  const suggestedSaveTitle = stageView
    ? defaultSavedViewTitle(stageView, stageOptions, savedViewTitles)
    : "";

  const selectSavedView = (viewId: string) => {
    const saved = savedViews.find((view) => view.id === viewId);
    if (!saved) return;
    clearEmptyReview();
    // The open view's own tab keeps the person's tweaks; Reset drops them.
    if (activeSavedView?.id === viewId) return;
    const keepsReview = saved.panes.some(
      (pane) =>
        pane.source.kind === "decision-queue" &&
        pane.source.node_id === decisionQueueNodeId,
    );
    if (keepsReview) {
      openSavedView(saved);
    } else {
      guardDecisions(() => openSavedView(saved));
    }
  };
  const saveNewView = (title: string) => {
    if (!stageView || savedViews.length >= MAX_SAVED_VIEWS) return;
    const saved = stageViewToPresentation(stageView, title, {
      id: `${SAVED_VIEW_ID_PREFIX}${createId()}`,
      syncModes: paneModes,
    });
    if (!saved) return;
    const committed = commitArtifactViewers((current) => ({
      ...current,
      views: [...current.views, saved],
    }));
    if (committed) openSavedView(saved);
  };
  const updateActiveView = () => {
    if (!activeSavedView || !stageView) return;
    const next = stageViewToPresentation(stageView, activeSavedView.title, {
      id: activeSavedView.id,
      syncModes: paneModes,
    });
    if (!next) return;
    commitArtifactViewers((current) => ({
      ...current,
      views: current.views.map((view) => (view.id === next.id ? next : view)),
    }));
  };
  const resetActiveView = () => {
    if (activeSavedView) openSavedView(activeSavedView);
  };
  const renameView = (viewId: string, title: string) => {
    const trimmed = title.trim().slice(0, SAVED_VIEW_TITLE_MAX_LENGTH).trim();
    if (!trimmed) return;
    commitArtifactViewers((current) => ({
      ...current,
      views: current.views.map((view) =>
        view.id === viewId ? { ...view, title: trimmed } : view,
      ),
    }));
  };
  const duplicateView = (viewId: string) => {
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
  const deleteView = (viewId: string) => {
    const committed = commitArtifactViewers((current) => ({
      ...current,
      views: current.views.filter((view) => view.id !== viewId),
    }));
    // Closing forgets the view too: a Stage reopened on a deleted view would
    // keep a `?view=` that no longer opens anything.
    if (committed && activeSavedView?.id === viewId) dismissStage();
  };
  const newBlankView = () => {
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
    deleteView,
    newBlankView,
  };
}
