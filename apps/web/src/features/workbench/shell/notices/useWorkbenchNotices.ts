"use client";

import * as React from "react";

import type { ArtifactCardActivity } from "../../artifacts/artifact-interactions";
import { useOutputHistory } from "../review/use-output-history";
import type { ReviewableOutput } from "../review/reviewable";
import { issueNotices, runOutcomeInView, type Notice } from "./notice-model";
import {
  assembleWorkbenchNotices,
  buildRunOutcomeNotice,
  resolveRunCanCompare,
  resolveRunDecisionTarget,
  resolveRunReviewTarget,
  type AssembleWorkbenchNoticesInput,
  type BuildRunOutcomeNoticeInput,
} from "./run-outcome-notice-model";

/**
 * What the workbench already holds. This hook derives whether Steps or Runs
 * already shows the outcome, the decision and review targets, and whether
 * Compare has this step's own earlier output.
 */
export interface WorkbenchNoticesInput
  extends
    Omit<
      BuildRunOutcomeNoticeInput,
      "runsInView" | "runDecisionTarget" | "runReviewTarget" | "runCanCompare"
    >,
    Omit<AssembleWorkbenchNoticesInput, "standingIssues" | "runNotice"> {
  readonly panel: { readonly open: boolean; readonly view: string };
  readonly isDecisionStep: (nodeId: string) => boolean;
  readonly reviewOutputs: readonly ReviewableOutput[];
  readonly workspaceId: string;
  readonly projectId: string | null;
  readonly registryError: unknown;
  readonly persistenceError: string | null;
  readonly runError: string | null;
  readonly runErrorNodeId?: string | null;
  readonly dismissPersistenceError: (message: string) => void;
  readonly dismissRunError: (message: string) => void;
  readonly cardActivity: ArtifactCardActivity | null;
  /** Retry the failed draft save; present only while the autosave failed. */
  readonly onRetrySave?: () => void;
}

export interface WorkbenchNoticesResult {
  readonly notices: Notice[];
  readonly runNotice: Notice | null;
  readonly standingIssues: Notice[];
}

/**
 * The run outcome notice (§7.1 Finished, §7.4) and the workbench toast list.
 * Steps or Runs already shows the outcome, so an open one of those clears it.
 */
export function useWorkbenchNotices(
  input: WorkbenchNoticesInput,
): WorkbenchNoticesResult {
  const {
    panel,
    runOutcome,
    clearRunOutcome,
    isDecisionStep,
    reviewOutputs,
    workspaceId,
    projectId,
    graphId,
    nodeInstanceStates,
    runStates,
    nodes,
    enginesOf,
    canStartRun,
    openDecisionQueue,
    openReviewAt,
    onRunOutOfDate,
    openAddKey,
    openSettings,
    pickEngineFor,
    runWorkflow,
    showStep,
    registryError,
    persistenceError,
    runError,
    runErrorNodeId,
    dismissPersistenceError,
    dismissRunError,
    cardActivity,
    onRetrySave,
    dismissLinkedView,
    engineConnectNotice,
    undoEngineConnect,
    dismissEngineConnectNotice,
    cleanupToast,
    undoCleanup,
    dismissCleanupToast,
    deleteNotices,
    undoDelete,
    dismissDelete,
  } = input;

  const runsInView = runOutcomeInView(panel);
  React.useEffect(() => {
    if (runOutcome && runsInView) clearRunOutcome();
  }, [clearRunOutcome, runOutcome, runsInView]);

  const progressSnapshot =
    runOutcome?.graphId === graphId ? runOutcome.progressSnapshot : [];
  const runDecisionTarget = resolveRunDecisionTarget(
    runOutcome,
    progressSnapshot,
    isDecisionStep,
  );
  const runReviewTarget = resolveRunReviewTarget(
    runOutcome,
    progressSnapshot,
    reviewOutputs,
  );
  // A null node id leaves the history key empty, so nothing is fetched until
  // there is a review target. Compare stays off while that read is loading
  // or has no data, which also ignores entries kept from an earlier step.
  const runTargetHistory = useOutputHistory({
    workspaceId,
    projectId,
    graphId,
    nodeId: runReviewTarget?.nodeId ?? null,
    fingerprint:
      runReviewTarget === null
        ? null
        : (nodeInstanceStates[runReviewTarget.nodeId]
            ?.last_result_fingerprint ?? null),
  });
  const runCanCompare = resolveRunCanCompare(runReviewTarget, runTargetHistory);

  const standingIssues = React.useMemo(
    () =>
      issueNotices(
        { registryError, persistenceError, runError, runErrorNodeId },
        {
          onDismissSave: dismissPersistenceError,
          onDismissRun: dismissRunError,
          onShowStep: showStep,
          onRetrySave,
        },
      ),
    [
      dismissPersistenceError,
      dismissRunError,
      persistenceError,
      registryError,
      runError,
      runErrorNodeId,
      showStep,
      onRetrySave,
    ],
  );

  const runNotice = buildRunOutcomeNotice({
    runOutcome,
    graphId,
    runsInView,
    runStates,
    nodes,
    nodeInstanceStates,
    enginesOf,
    runDecisionTarget,
    runReviewTarget,
    runCanCompare,
    canStartRun,
    clearRunOutcome,
    openDecisionQueue,
    openReviewAt,
    onRunOutOfDate,
    openAddKey,
    openSettings,
    pickEngineFor,
    runWorkflow,
    showStep,
  });
  const notices = assembleWorkbenchNotices({
    cardActivity,
    dismissLinkedView,
    standingIssues,
    runNotice,
    engineConnectNotice,
    undoEngineConnect,
    dismissEngineConnectNotice,
    cleanupToast,
    undoCleanup,
    dismissCleanupToast,
    deleteNotices,
    undoDelete,
    dismissDelete,
  });
  return { notices, runNotice, standingIssues };
}
