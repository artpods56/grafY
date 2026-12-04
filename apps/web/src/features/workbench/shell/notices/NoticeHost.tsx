"use client";

import { Toast } from "@base-ui/react/toast";

import { t } from "@/lib/i18n";

import type { ArtifactViewerActivity } from "../../artifacts/artifact-interactions";
import { CanvasCleanupNotice } from "../CanvasCleanupNotice";
import { EngineConnectNotice } from "../EngineConnectNotice";
import {
  GlobalIssueToastList,
  type GlobalIssue,
} from "../GlobalIssueToastList";
import { LinkedViewActivityToast } from "../LinkedViewActivityToast";

export type WorkbenchToastManager = ReturnType<typeof Toast.createToastManager>;

export interface NoticeHostProps {
  /** Linked-view feedback on an artifact card, or null. */
  viewerActivity: ArtifactViewerActivity | null;
  /** Dismisses the linked-view toast; absent while it dismisses itself. */
  onDismissViewerActivity?: () => void;

  /** The manager the workbench adds its own one-off toasts through. */
  toastManager: WorkbenchToastManager;
  globalIssues: readonly GlobalIssue[];
  onDismissGlobalIssue: (issue: GlobalIssue) => void;

  /** The engine-connect toast's lead, or null when there is none. */
  engineConnectLead: string | null;
  onUndoEngineConnect: () => void;
  onDismissEngineConnect: () => void;

  /** The cleanup toast, or null when there is none. */
  cleanupNotice: { key: string; lead: string } | null;
  onUndoCleanup: () => void;
  onDismissCleanup: () => void;

  /** The Delete notice with its Undo, or null when there is none. */
  deleteNotice?: { key: string; lead: string } | null;
  onUndoDelete?: () => void;
  onDismissDelete?: () => void;
}

/**
 * One mount point for the workbench's notices. Each notice keeps its own
 * provider, position and timer; this only gathers them in one place.
 */
export function NoticeHost({
  viewerActivity,
  onDismissViewerActivity,
  toastManager,
  globalIssues,
  onDismissGlobalIssue,
  engineConnectLead,
  onUndoEngineConnect,
  onDismissEngineConnect,
  cleanupNotice,
  onUndoCleanup,
  onDismissCleanup,
  deleteNotice = null,
  onUndoDelete = () => undefined,
  onDismissDelete = () => undefined,
}: NoticeHostProps) {
  return (
    <>
      <LinkedViewActivityToast
        activity={viewerActivity}
        onRetry={viewerActivity?.retry}
        onDismiss={onDismissViewerActivity}
      />
      <Toast.Provider timeout={8000} limit={3} toastManager={toastManager}>
        <GlobalIssueToastList
          issues={globalIssues}
          onDismiss={onDismissGlobalIssue}
        />
      </Toast.Provider>
      <EngineConnectNotice
        lead={engineConnectLead}
        onUndo={onUndoEngineConnect}
        onDismiss={onDismissEngineConnect}
      />
      <CanvasCleanupNotice
        noticeKey={cleanupNotice?.key ?? null}
        lead={cleanupNotice?.lead ?? null}
        onUndo={onUndoCleanup}
        onDismiss={onDismissCleanup}
      />
      <CanvasCleanupNotice
        noticeKey={deleteNotice?.key ?? null}
        lead={deleteNotice?.lead ?? null}
        onUndo={onUndoDelete}
        onDismiss={onDismissDelete}
        regionLabel={t("notice.deleteRegion")}
      />
    </>
  );
}
