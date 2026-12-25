import { t } from "@/lib/i18n";

import {
  ROOM_COMMAND_QUEUE_CAP,
  type ProjectRoomStatus,
} from "../../collaboration/protocol";

/** What the project bar's sync word says (§4 F1, sync states). */
export type SyncStatusKind =
  | "draft"
  | "saving"
  | "saved"
  | "failed"
  | "unsaved-decisions"
  | "viewer"
  | "offline"
  | "paused";

export interface SyncStatusInput {
  /** The `/new` draft: no Project exists yet. */
  readonly draft: boolean;
  /** The draft's first save is in flight. */
  readonly saving: boolean;
  /** The draft's last save was rejected. */
  readonly saveFailed?: boolean;
  /** This person may not edit the saved Project. */
  readonly viewer: boolean;
  readonly roomStatus: ProjectRoomStatus;
  /** Command batches the room has not confirmed (queued plus in flight). */
  readonly pendingCount: number;
  /** The room still holds unconfirmed commands (or awaits a full snapshot). */
  readonly hasPending: boolean;
  /**
   * Review decisions made but not saved. They live only in the open review
   * until Save, so the bar must not say Saved over them.
   */
  readonly unsavedDecisions: number;
}

export interface SyncStatus {
  readonly kind: SyncStatusKind;
  readonly label: string;
  /**
   * The outbox is full: the canvas goes read-only until it drains (P10),
   * because another edit could not be queued.
   */
  readonly editingPaused: boolean;
}

const OFFLINE_STATUSES: ReadonlySet<ProjectRoomStatus> = new Set([
  "reconnecting",
  "unsynchronized",
  "stopped",
]);

/** The outbox holds as many batches as it can take (`queue_full`). */
export function outboxFull(pendingCount: number): boolean {
  return pendingCount >= ROOM_COMMAND_QUEUE_CAP;
}

export function syncStatus(input: SyncStatusInput): SyncStatus {
  if (input.draft) {
    if (input.saving) return status("saving", t("project.sync.saving"));
    if (input.saveFailed) return status("failed", t("notice.saveFailed"));
    return status("draft", t("project.sync.notSaved"));
  }
  if (outboxFull(input.pendingCount)) {
    return {
      kind: "paused",
      label: t("project.sync.paused"),
      editingPaused: true,
    };
  }
  if (OFFLINE_STATUSES.has(input.roomStatus) && input.pendingCount > 0) {
    return status(
      "offline",
      t("project.sync.offline", { count: input.pendingCount }),
    );
  }
  if (input.viewer) return status("viewer", t("project.sync.viewOnly"));
  if (input.unsavedDecisions > 0) {
    return status(
      "unsaved-decisions",
      t("project.sync.unsavedDecisions", { count: input.unsavedDecisions }),
    );
  }
  if (input.hasPending || input.pendingCount > 0) {
    return status("saving", t("project.sync.saving"));
  }
  return status("saved", t("project.sync.saved"));
}

function status(kind: SyncStatusKind, label: string): SyncStatus {
  return { kind, label, editingPaused: false };
}
