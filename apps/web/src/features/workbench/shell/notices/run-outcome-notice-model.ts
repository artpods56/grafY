import type { RunStatus } from "@/lib/api";
import type { InstanceHistoryEntry } from "@/lib/api/contract";
import { t } from "@/lib/i18n";

import type { ArtifactCardActivity } from "../../artifacts/artifact-interactions";
import type { SettingsSectionId } from "../../routes";
import { COMPARE_PREVIOUS, canCompare } from "../review/compare-model";
import type { ReviewableOutput } from "../review/reviewable";
import {
  failureSettingsSection,
  type ServerFailureDetail,
} from "../run/failure-copy";
import { readFailureCopy } from "../run/read-failure";
import {
  linkedViewNotice,
  noticeKey,
  undoNotice,
  type Notice,
  type NoticeAction,
} from "./notice-model";

/**
 * The run-outcome notice (§7.1 Finished, §7.4) and the workbench toast list,
 * as pure functions. `useWorkbenchNotices` is the React host.
 */

/** How this tab's last Run ended, the fields the notice reads. */
export interface RunOutcomeSnapshot {
  readonly quiet?: boolean;
  readonly runId: string;
  /** The Graph this Run was asked of; null for the canvas or named steps. */
  readonly scopeGraphId: string | null;
  readonly progressSnapshot: readonly string[];
  readonly status: RunStatus;
  readonly documentMoved: boolean;
  /** Steps a whole-canvas Run left out because they wait for a call. */
  readonly skippedNodeIds?: readonly string[];
}

/** The node fields a failed Run's sentence and actions read. */
export interface RunOutcomeNode {
  readonly id: string;
  readonly data: {
    readonly spec: {
      readonly title: string;
      readonly inputs: readonly {
        readonly name: string;
        readonly title?: string | null;
      }[];
    };
  };
}

/** Instance fields the outcome notice and its Compare target read. */
export interface RunNoticeInstance {
  readonly state: string;
  readonly error_code?: string | null;
  readonly error_detail?: ServerFailureDetail | null;
  readonly error?: string | null;
  readonly last_result_fingerprint?: string | null;
}

/** One engine wired into a failed step. */
export interface RunNoticeEngine {
  readonly id: string;
  readonly title: string;
}

/**
 * The last decision step in the Run's snapshot. Null unless the Run
 * succeeded, and null when none of those steps decides.
 */
export function resolveRunDecisionTarget(
  runOutcome: RunOutcomeSnapshot | null,
  progressSnapshot: readonly string[],
  isDecisionStep: (nodeId: string) => boolean,
): string | null {
  if (runOutcome?.status !== "succeeded") return null;
  const lastId = [...progressSnapshot]
    .reverse()
    .find((id) => isDecisionStep(id));
  return lastId ?? null;
}

/**
 * The last step of the Run that has something to review, and its first
 * reviewable output (as the selection's Review picks). Null unless the Run
 * succeeded.
 */
export function resolveRunReviewTarget(
  runOutcome: RunOutcomeSnapshot | null,
  progressSnapshot: readonly string[],
  reviewOutputs: readonly ReviewableOutput[],
): ReviewableOutput | null {
  if (runOutcome?.status !== "succeeded") return null;
  const last = [...reviewOutputs]
    .reverse()
    .find((output) => progressSnapshot.includes(output.nodeId));
  if (!last) return null;
  return reviewOutputs.find((output) => output.nodeId === last.nodeId) ?? null;
}

/**
 * History `useOutputHistory` returns, narrowed to what Compare reads.
 * `isLoading` stays true while SWR is still showing another step's entries
 * (`keepPreviousData`); `data` is absent when the key is empty.
 */
export interface RunTargetHistory {
  readonly isLoading: boolean;
  readonly data?: {
    readonly entries: readonly InstanceHistoryEntry[];
  } | null;
}

/** Compare is on only for this step's own finished history. */
export function resolveRunCanCompare(
  target: ReviewableOutput | null,
  history: RunTargetHistory,
): boolean {
  if (target === null || history.isLoading || history.data == null) {
    return false;
  }
  return canCompare(history.data.entries, target.port);
}

export interface BuildRunOutcomeNoticeInput {
  readonly runOutcome: RunOutcomeSnapshot | null;
  readonly runsInView: boolean;
  readonly runStates: Readonly<
    Record<string, { readonly state: string } | undefined>
  >;
  readonly nodes: readonly RunOutcomeNode[];
  readonly nodeInstanceStates: Readonly<
    Record<string, RunNoticeInstance | undefined>
  >;
  readonly enginesOf: (nodeId: string) => readonly RunNoticeEngine[];
  readonly runDecisionTarget: string | null;
  readonly runReviewTarget: ReviewableOutput | null;
  readonly runCanCompare: boolean;
  readonly canStartRun: boolean;
  readonly clearRunOutcome: () => void;
  readonly openDecisionQueue: (nodeId: string) => void;
  readonly openReviewAt: (
    nodeId: string,
    port: string,
    options?: { readonly compare?: string },
  ) => void;
  /** Runs that Graph again, or the canvas when it is null. */
  readonly onRunAgain: (graphId: string | null) => void;
  readonly openAddKey: (engineId: string) => void;
  readonly openSettings: (section: SettingsSectionId) => void;
  readonly pickEngineFor: (nodeId: string) => void;
  readonly runWorkflow: (scope: "selected", nodeIds: readonly string[]) => void;
  readonly showStep: (nodeId: string) => void;
}

/** The outcome toast, or null when a panel already shows it. */
export function buildRunOutcomeNotice(
  input: BuildRunOutcomeNoticeInput,
): Notice | null {
  const {
    runOutcome,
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
    onRunAgain,
    openAddKey,
    openSettings,
    pickEngineFor,
    runWorkflow,
    showStep,
  } = input;
  if (
    !runOutcome ||
    (runOutcome.quiet && runOutcome.status === "succeeded") ||
    runsInView ||
    (runOutcome.documentMoved &&
      runOutcome.status !== "failed" &&
      runOutcome.status !== "interrupted")
  ) {
    return null;
  }
  const { progressSnapshot } = runOutcome;
  const key = noticeKey("run", runOutcome.runId);
  const dismiss = {
    dismissLabel: t("notice.dismiss"),
    onDismiss: clearRunOutcome,
  };
  if (runOutcome.status === "succeeded") {
    const done = progressSnapshot.filter(
      (id) => runStates[id]?.state === "fresh",
    ).length;
    let actions: readonly NoticeAction[] | undefined;
    if (runDecisionTarget) {
      const nodeId = runDecisionTarget;
      actions = [
        {
          label: t("steps.action.reviewDecisions"),
          onClick: () => {
            clearRunOutcome();
            openDecisionQueue(nodeId);
          },
        },
      ];
    } else if (runReviewTarget) {
      const target = runReviewTarget;
      const review: NoticeAction[] = [
        {
          label: t("notice.run.review"),
          onClick: () => {
            clearRunOutcome();
            openReviewAt(target.nodeId, target.port);
          },
        },
      ];
      if (runCanCompare) {
        review.push({
          label: t("notice.run.compare"),
          onClick: () => {
            clearRunOutcome();
            openReviewAt(target.nodeId, target.port, {
              compare: COMPARE_PREVIOUS,
            });
          },
        });
      }
      actions = review;
    }
    const skipped = runOutcome.skippedNodeIds?.length ?? 0;
    return {
      key,
      channel: "run",
      kind: "success",
      title: t("notice.run.done", { count: done }),
      description:
        skipped > 0 ? t("notice.run.skipped", { count: skipped }) : undefined,
      actions,
      ...dismiss,
    };
  }
  if (runOutcome.status === "cancelled") {
    return {
      key,
      channel: "run",
      kind: "info",
      title: t("run.stopped"),
      ...dismiss,
    };
  }
  if (runOutcome.status === "interrupted") {
    return {
      key,
      channel: "run",
      kind: "error",
      title: t("failure.interruptedRun"),
      actions: [
        {
          label: t("failure.action.runAgain"),
          onClick: () => {
            clearRunOutcome();
            onRunAgain(runOutcome.scopeGraphId);
          },
        },
      ],
      ...dismiss,
    };
  }
  const failedId = progressSnapshot.find(
    (id) =>
      runStates[id]?.state === "failed" ||
      nodeInstanceStates[id]?.state === "failed",
  );
  const failedNode = nodes.find((node) => node.id === failedId);
  const copy = failedNode
    ? readFailureCopy(
        {
          code: nodeInstanceStates[failedNode.id]?.error_code,
          detail: nodeInstanceStates[failedNode.id]?.error_detail,
          message: nodeInstanceStates[failedNode.id]?.error,
        },
        {
          step: failedNode.data.spec.title,
          nodeId: failedNode.id,
          titleOf: (id) =>
            nodes.find((node) => node.id === id)?.data.spec.title,
          inputTitleOf: (id, portName) =>
            nodes
              .find((node) => node.id === id)
              ?.data.spec.inputs.find((port) => port.name === portName)
              ?.title ?? undefined,
          engines: enginesOf(failedNode.id),
        },
      )
    : null;
  const actions: NoticeAction[] = [];
  const settingsSection = failureSettingsSection(copy?.action ?? null);
  if (copy && failedNode) {
    if (copy.action === "step.addKey") {
      const engineId = copy.engineNodeId ?? enginesOf(failedNode.id)[0]?.id;
      if (engineId) {
        actions.push({
          label: t("failure.action.addKey"),
          onClick: () => openAddKey(engineId),
        });
      }
    } else if (settingsSection) {
      const section = settingsSection;
      actions.push({
        label: copy.actionLabel ?? t("failure.action.checkKey"),
        onClick: () => openSettings(section),
      });
    } else if (copy.action === "step.pickEngine") {
      actions.push({
        label: t("failure.action.pickEngine"),
        onClick: () => pickEngineFor(failedNode.id),
      });
    } else if (copy.action === "run.retryFailed" && canStartRun) {
      actions.push({
        label: t("failure.action.retryFailed"),
        onClick: () => runWorkflow("selected", [failedNode.id]),
      });
    }
    actions.push({
      label: t("failure.action.showStep"),
      onClick: () => showStep(failedNode.id),
    });
  }
  return {
    key,
    channel: "run",
    kind: "error",
    title: copy?.sentence ?? t("notice.run.failed", { count: 1 }),
    actions,
    ...dismiss,
  };
}

/** One Undo the toast list turns into an authoring notice. */
export interface UndoLead {
  readonly key: string;
  readonly lead: string;
}

export interface AssembleWorkbenchNoticesInput {
  readonly cardActivity: ArtifactCardActivity | null;
  readonly dismissLinkedView: () => void;
  readonly standingIssues: readonly Notice[];
  readonly runNotice: Notice | null;
  readonly engineConnectNotice: {
    readonly lead: string;
    readonly undoNodeId: string;
  } | null;
  readonly undoEngineConnect: () => void;
  readonly dismissEngineConnectNotice: () => void;
  readonly cleanupToast: UndoLead | null;
  readonly undoCleanup: () => void;
  readonly dismissCleanupToast: () => void;
  readonly deleteNotices: readonly UndoLead[];
  readonly undoDelete: (key: string) => void;
  readonly dismissDelete: (key: string) => void;
}

/**
 * The workbench toast list, top to bottom: linked view, standing failures,
 * the run outcome, then Undo for engine connect, tidy up and delete.
 */
export function assembleWorkbenchNotices(
  input: AssembleWorkbenchNoticesInput,
): Notice[] {
  const {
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
  } = input;
  const notices: Notice[] = [];
  if (cardActivity) {
    notices.push(
      linkedViewNotice(cardActivity, {
        onRetry: cardActivity.retry,
        onDismiss:
          cardActivity.state === "warning" || cardActivity.state === "error"
            ? dismissLinkedView
            : undefined,
      }),
    );
  }
  notices.push(...standingIssues);
  if (runNotice) notices.push(runNotice);
  if (engineConnectNotice) {
    notices.push(
      undoNotice({
        undo: "engineConnect",
        key: engineConnectNotice.undoNodeId,
        title: engineConnectNotice.lead,
        onUndo: undoEngineConnect,
        onDismiss: dismissEngineConnectNotice,
      }),
    );
  }
  if (cleanupToast) {
    notices.push(
      undoNotice({
        undo: "tidyUp",
        key: cleanupToast.key,
        title: cleanupToast.lead,
        onUndo: undoCleanup,
        onDismiss: dismissCleanupToast,
      }),
    );
  }
  for (const deleteNotice of deleteNotices) {
    notices.push(
      undoNotice({
        undo: "delete",
        key: deleteNotice.key,
        title: deleteNotice.lead,
        onUndo: () => undoDelete(deleteNotice.key),
        onDismiss: () => dismissDelete(deleteNotice.key),
      }),
    );
  }
  return notices;
}
