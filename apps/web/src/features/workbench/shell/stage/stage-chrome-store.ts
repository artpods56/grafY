/**
 * External store bridging the persistent `<StageSessionOwner>` to the rest of
 * the Workbench shell (`WorkbenchBody`, `WorkbenchProjectBar`,
 * `CanvasPresenceCorner`).
 *
 * Pure TypeScript — zero React, DOM, or Next imports.
 *
 * `WorkbenchBody` subscribes only to `stageOpen` and `reviewEditing`;
 * `WorkbenchProjectBar` and `CanvasPresenceCorner` subscribe to their own
 * narrow slices. Stage-internal churn (Flow hover, Sequence Review paging,
 * split resize, pane maximization, lineage brushing) therefore causes zero
 * rerenders of `WorkbenchBody`, `CanvasHost`, `ProjectBar`, or `PresenceCorner`.
 */

import type { PresencePerson } from "../../collaboration/presence-people";
import type { PresenceFollow } from "../presence/usePresenceFollow";
import type { LeaveIntent } from "../review/decision-leave-reducer";
import type { ReviewFilter } from "../review/review-reducer";
import type { FreshnessPane } from "../run/run-freshness-model";

export interface OpenReviewOptions {
  readonly filter?: ReviewFilter;
  readonly edit?: boolean;
  readonly index?: number;
  /** `previous` or a history entry: open in Compare (§7.6). */
  readonly compare?: string;
  /** A history entry, shown read-only (Runs' Open output). */
  readonly history?: string;
}

/** null without a View (including empty Review), [] when no pane names a step. */
type FreshnessPanes = readonly FreshnessPane[] | null;

export interface StageChromePublishInput {
  readonly stageOpen: boolean;
  readonly reviewEditing: boolean;
  readonly unsavedDecisionCount: number;
  readonly activeSavedViewId: string | null;
  readonly activeViewDirty: boolean;
  readonly canEditViews: boolean;
  readonly canSaveCurrent: boolean;
  readonly suggestedSaveTitle: string;
  readonly freshnessPanes: FreshnessPanes;
  readonly presencePeople: readonly PresencePerson[];
  readonly presenceFollowing: PresencePerson | null;
  readonly observationFollowing: boolean;
  readonly observationLocal: boolean;
}

export interface StageProjectBarSlice {
  readonly stageOpen: boolean;
  readonly unsavedDecisionCount: number;
  readonly activeSavedViewId: string | null;
  readonly activeViewDirty: boolean;
  readonly canEditViews: boolean;
  readonly canSaveCurrent: boolean;
  readonly suggestedSaveTitle: string;
  readonly freshnessPanes: FreshnessPanes;
  readonly presence: PresenceFollow;
  readonly observationFollowing: boolean;
  readonly observationLocal: boolean;
}

export interface StageChromeSnapshot {
  readonly stageOpen: boolean;
  readonly reviewEditing: boolean;
  readonly unsavedDecisionCount: number;
  readonly activeSavedViewId: string | null;
  readonly activeViewDirty: boolean;
  readonly canEditViews: boolean;
  readonly canSaveCurrent: boolean;
  readonly suggestedSaveTitle: string;
  readonly freshnessPanes: FreshnessPanes;
  readonly presence: PresenceFollow;
  readonly observationFollowing: boolean;
  readonly observationLocal: boolean;
  readonly projectBar: StageProjectBarSlice;
}

export interface StageChromeActions {
  readonly requestLeave: (intent: LeaveIntent) => void;
  readonly openStageDefault: () => void;
  readonly openReviewAt: (
    nodeId: string,
    port: string,
    options?: OpenReviewOptions,
  ) => void;
  readonly openDecisionQueue: (nodeId: string) => void;
  readonly openOutputInStage: (
    stepId: string,
    output: { readonly port: string },
  ) => void;
  readonly openOutputToEditInReview: (
    stepId: string,
    port: string,
    index: number,
  ) => boolean;
  readonly openInStage: (ids: readonly string[]) => void;
  readonly leaveReview: () => void;
  readonly closeReview: () => void;
  readonly selectSavedView: (viewId: string) => void;
  readonly saveNewView: (title: string) => void;
  readonly updateActiveView: () => void;
  readonly resetActiveView: () => void;
  readonly renameView: (viewId: string, title: string) => void;
  readonly duplicateView: (viewId: string) => void;
  readonly deleteView: (viewId: string) => void;
  readonly newBlankView: () => void;
  readonly clearInspection: () => void;
  readonly followPresence: (person: PresencePerson) => void;
  readonly jumpToPresence: (person: PresencePerson) => void;
  readonly stopPresence: () => void;
}

export interface StageChromeStore {
  getSnapshot(): StageChromeSnapshot;
  publish(next: StageChromePublishInput): void;
  subscribe(listener: () => void): () => void;
  /**
   * Registers the live owner handlers and returns an identity-checked disposer
   * that restores no-op handlers if no newer registration superseded it.
   */
  registerActions(handlers: StageChromeActions): () => void;
  readonly actions: StageChromeActions;
}

const EMPTY_PEOPLE: readonly PresencePerson[] = [];

function sameFreshnessPanes(
  left: FreshnessPanes,
  right: FreshnessPanes,
): boolean {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (
      left[i]!.nodeId !== right[i]!.nodeId ||
      left[i]!.title !== right[i]!.title
    ) {
      return false;
    }
  }
  return true;
}

function samePeople(
  left: readonly PresencePerson[],
  right: readonly PresencePerson[],
): boolean {
  if (left === right) return true;
  return left.length === 0 && right.length === 0;
}

const NOOP_ACTIONS: StageChromeActions = {
  requestLeave: () => {},
  openStageDefault: () => {},
  openReviewAt: () => {},
  openDecisionQueue: () => {},
  openOutputInStage: () => {},
  openOutputToEditInReview: () => false,
  openInStage: () => {},
  leaveReview: () => {},
  closeReview: () => {},
  selectSavedView: () => {},
  saveNewView: () => {},
  updateActiveView: () => {},
  resetActiveView: () => {},
  renameView: () => {},
  duplicateView: () => {},
  deleteView: () => {},
  newBlankView: () => {},
  clearInspection: () => {},
  followPresence: () => {},
  jumpToPresence: () => {},
  stopPresence: () => {},
};

export function createStageChromeStore(
  initialStageOpen = false,
): StageChromeStore {
  let handlers: StageChromeActions = NOOP_ACTIONS;
  const listeners = new Set<() => void>();

  const actions: StageChromeActions = {
    requestLeave: (intent) => handlers.requestLeave(intent),
    openStageDefault: () => handlers.openStageDefault(),
    openReviewAt: (nodeId, port, options) =>
      handlers.openReviewAt(nodeId, port, options),
    openDecisionQueue: (nodeId) => handlers.openDecisionQueue(nodeId),
    openOutputInStage: (stepId, output) =>
      handlers.openOutputInStage(stepId, output),
    openOutputToEditInReview: (stepId, port, index) =>
      handlers.openOutputToEditInReview(stepId, port, index),
    openInStage: (ids) => handlers.openInStage(ids),
    leaveReview: () => handlers.leaveReview(),
    closeReview: () => handlers.closeReview(),
    selectSavedView: (viewId) => handlers.selectSavedView(viewId),
    saveNewView: (title) => handlers.saveNewView(title),
    updateActiveView: () => handlers.updateActiveView(),
    resetActiveView: () => handlers.resetActiveView(),
    renameView: (viewId, title) => handlers.renameView(viewId, title),
    duplicateView: (viewId) => handlers.duplicateView(viewId),
    deleteView: (viewId) => handlers.deleteView(viewId),
    newBlankView: () => handlers.newBlankView(),
    clearInspection: () => handlers.clearInspection(),
    followPresence: (person) => handlers.followPresence(person),
    jumpToPresence: (person) => handlers.jumpToPresence(person),
    stopPresence: () => handlers.stopPresence(),
  };

  const initialPresence: PresenceFollow = {
    people: EMPTY_PEOPLE,
    following: null,
    follow: actions.followPresence,
    jumpTo: actions.jumpToPresence,
    stop: actions.stopPresence,
  };

  const initialProjectBar: StageProjectBarSlice = {
    stageOpen: initialStageOpen,
    unsavedDecisionCount: 0,
    activeSavedViewId: null,
    activeViewDirty: false,
    canEditViews: false,
    canSaveCurrent: false,
    suggestedSaveTitle: "",
    freshnessPanes: null,
    presence: initialPresence,
    observationFollowing: false,
    observationLocal: false,
  };

  let snapshot: StageChromeSnapshot = {
    ...initialProjectBar,
    reviewEditing: false,
    projectBar: initialProjectBar,
  };

  function publish(incoming: StageChromePublishInput): void {
    const freshnessPanes = sameFreshnessPanes(
      snapshot.freshnessPanes,
      incoming.freshnessPanes,
    )
      ? snapshot.freshnessPanes
      : incoming.freshnessPanes;

    const presence: PresenceFollow =
      samePeople(snapshot.presence.people, incoming.presencePeople) &&
      snapshot.presence.following === incoming.presenceFollowing
        ? snapshot.presence
        : {
            people: incoming.presencePeople,
            following: incoming.presenceFollowing,
            follow: actions.followPresence,
            jumpTo: actions.jumpToPresence,
            stop: actions.stopPresence,
          };

    const projectBarChanged =
      snapshot.stageOpen !== incoming.stageOpen ||
      snapshot.unsavedDecisionCount !== incoming.unsavedDecisionCount ||
      snapshot.activeSavedViewId !== incoming.activeSavedViewId ||
      snapshot.activeViewDirty !== incoming.activeViewDirty ||
      snapshot.canEditViews !== incoming.canEditViews ||
      snapshot.canSaveCurrent !== incoming.canSaveCurrent ||
      snapshot.suggestedSaveTitle !== incoming.suggestedSaveTitle ||
      freshnessPanes !== snapshot.freshnessPanes ||
      presence !== snapshot.presence ||
      snapshot.observationFollowing !== incoming.observationFollowing ||
      snapshot.observationLocal !== incoming.observationLocal;

    const reviewEditingChanged =
      snapshot.reviewEditing !== incoming.reviewEditing;

    if (!projectBarChanged && !reviewEditingChanged) {
      return;
    }

    const projectBar: StageProjectBarSlice = projectBarChanged
      ? {
          stageOpen: incoming.stageOpen,
          unsavedDecisionCount: incoming.unsavedDecisionCount,
          activeSavedViewId: incoming.activeSavedViewId,
          activeViewDirty: incoming.activeViewDirty,
          canEditViews: incoming.canEditViews,
          canSaveCurrent: incoming.canSaveCurrent,
          suggestedSaveTitle: incoming.suggestedSaveTitle,
          freshnessPanes,
          presence,
          observationFollowing: incoming.observationFollowing,
          observationLocal: incoming.observationLocal,
        }
      : snapshot.projectBar;

    snapshot = {
      ...projectBar,
      reviewEditing: incoming.reviewEditing,
      projectBar,
    };

    for (const listener of [...listeners]) {
      listener();
    }
  }

  return {
    getSnapshot: () => snapshot,
    publish,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    registerActions: (next) => {
      handlers = next;
      return () => {
        if (handlers === next) {
          handlers = NOOP_ACTIONS;
        }
      };
    },
    actions,
  };
}

export const selectStageOpen = (snapshot: StageChromeSnapshot): boolean =>
  snapshot.stageOpen;

export const selectReviewEditing = (snapshot: StageChromeSnapshot): boolean =>
  snapshot.reviewEditing;

export const selectUnsavedDecisionCount = (
  snapshot: StageChromeSnapshot,
): number => snapshot.unsavedDecisionCount;

export const selectStagePresence = (
  snapshot: StageChromeSnapshot,
): PresenceFollow => snapshot.presence;

export const selectFreshnessPanes = (
  snapshot: StageChromeSnapshot,
): FreshnessPanes => snapshot.freshnessPanes;

export const selectProjectBarChrome = (
  snapshot: StageChromeSnapshot,
): StageProjectBarSlice => snapshot.projectBar;
