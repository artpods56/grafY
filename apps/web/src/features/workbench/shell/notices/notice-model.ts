import { t } from "@/lib/i18n";

import type { ArtifactViewerActivity } from "../../artifacts/artifact-interactions";
import type {
  GraphReadinessState,
  ProjectRoomStatus,
  ProjectRoomTerminalReason,
} from "../../collaboration";

/**
 * The notice model (§4 F14): kinds, durations, dedup keys and typed channels.
 * Pure; `NoticeHost` turns a `Notice` into one toast.
 */

/** How long a notice stays and what it offers. */
export type NoticeKind = "success" | "info" | "undo" | "error" | "progress";

/** Where a notice comes from; each channel keys its notices apart. */
export type NoticeChannel = "run" | "authoring" | "upload" | "room" | "view";

/** The icon a notice wears; the kind's own tone unless a notice names one. */
export type NoticeTone = "success" | "info" | "warning" | "error" | "progress";

/** What an Undo notice undoes. */
export type UndoNoticeKind = "tidyUp" | "engineConnect" | "delete";

/** Auto-dismiss after this many ms; 0 stays until closed. */
export const NOTICE_DURATION_MS: Readonly<Record<NoticeKind, number>> = {
  success: 4000,
  info: 6000,
  undo: 10_000,
  error: 0,
  progress: 0,
};

/** At most this many notices show at once, per tier. */
export const NOTICE_LIMIT = { wide: 3, compact: 2 } as const;

/** An error offers at most two actions. */
export const NOTICE_MAX_ACTIONS = 2;

export interface NoticeAction {
  readonly label: string;
  readonly ariaLabel?: string;
  readonly onClick: () => void;
}

export interface Notice {
  /** The dedup key: two notices with one key show as one. */
  readonly key: string;
  readonly channel: NoticeChannel;
  readonly kind: NoticeKind;
  readonly title: string;
  readonly description?: string;
  /** A small label above the title. */
  readonly eyebrow?: string;
  readonly tone?: NoticeTone;
  readonly undo?: UndoNoticeKind;
  readonly actions?: readonly NoticeAction[];
  /** The close button's accessible name; absent shows no close button. */
  readonly dismissLabel?: string;
  /** The person (or the timer) closed it. */
  readonly onDismiss?: () => void;
}

/** What a toast carries for the host to draw. */
export interface NoticeData {
  readonly channel: NoticeChannel | null;
  readonly kind: NoticeKind;
  readonly tone: NoticeTone;
  readonly eyebrow?: string;
  readonly undo?: UndoNoticeKind;
  readonly actions: readonly NoticeAction[];
  readonly dismissLabel?: string;
}

export function noticeKey(
  channel: NoticeChannel,
  ...parts: readonly string[]
): string {
  return [channel, ...parts].join(":");
}

/** The kind's own icon tone. */
export function noticeTone(kind: NoticeKind): NoticeTone {
  if (kind === "undo") return "success";
  return kind;
}

/** A toast `type` from a one-off `toastManager.add` read as a kind. */
export function noticeKindOf(type: string | undefined): NoticeKind {
  if (
    type === "success" ||
    type === "undo" ||
    type === "error" ||
    type === "info"
  ) {
    return type;
  }
  if (type === "loading" || type === "progress") return "progress";
  return "info";
}

/** What changes a shown notice; equal signatures never re-add (or re-time) it. */
export function noticeSignature(notice: Notice): string {
  return JSON.stringify([
    notice.key,
    notice.kind,
    notice.tone ?? "",
    notice.title,
    notice.description ?? "",
    notice.eyebrow ?? "",
    (notice.actions ?? []).map((action) => action.label),
    notice.dismissLabel ?? "",
  ]);
}

/** Keeps the first notice of each key, in order. */
export function dedupeNotices(notices: readonly Notice[]): Notice[] {
  const seen = new Set<string>();
  const out: Notice[] = [];
  for (const notice of notices) {
    if (seen.has(notice.key)) continue;
    seen.add(notice.key);
    out.push(notice);
  }
  return out;
}

export interface NoticeToast {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly type: NoticeKind;
  readonly timeout: number;
  readonly priority: "low" | "high";
  readonly data: NoticeData;
}

/** The toast options for one notice (actions capped at two). */
export function noticeToast(notice: Notice): NoticeToast {
  return {
    id: notice.key,
    title: notice.title,
    description: notice.description,
    type: notice.kind,
    timeout: NOTICE_DURATION_MS[notice.kind],
    priority: notice.kind === "error" ? "high" : "low",
    data: {
      channel: notice.channel,
      kind: notice.kind,
      tone: notice.tone ?? noticeTone(notice.kind),
      eyebrow: notice.eyebrow,
      undo: notice.undo,
      actions: (notice.actions ?? []).slice(0, NOTICE_MAX_ACTIONS),
      dismissLabel: notice.dismissLabel,
    },
  };
}

export interface OneOffToast {
  id?: string;
  title?: unknown;
  description?: unknown;
  type?: string;
  timeout?: number;
  data?: object;
}

/**
 * Fills a one-off toast's gaps: its kind's duration, a dedup id from its
 * words (so two identical notices show as one) and the data the host draws.
 */
export function withNoticeDefaults<T extends OneOffToast>(
  options: T,
): T & { id: string; timeout: number; data: object } {
  const kind = noticeKindOf(options.type);
  const words = [options.title, options.description]
    .map((part) => (typeof part === "string" ? part : ""))
    .join("|");
  return {
    ...options,
    id: options.id ?? `notice:${kind}:${words}`,
    timeout: options.timeout ?? NOTICE_DURATION_MS[kind],
    data: options.data ?? {
      channel: null,
      kind,
      tone: noticeTone(kind),
      actions: [],
      dismissLabel: kind === "error" ? t("notice.dismiss") : undefined,
    },
  };
}

/* ── The workbench's standing notices ─────────────────────────────── */

export interface WorkbenchIssues {
  readonly registryError: unknown;
  readonly persistenceError: string | null;
  readonly runError: string | null;
  readonly runErrorNodeId?: string | null;
}

/**
 * The standing failures, one notice each. Titles name the thing; a run or
 * authoring failure is its own sentence, so it is the title. Keyed by the
 * message, so the same failure twice shows one notice.
 */
export function issueNotices(
  {
    registryError,
    persistenceError,
    runError,
    runErrorNodeId = null,
  }: WorkbenchIssues,
  handlers: {
    readonly onDismissSave: (message: string) => void;
    readonly onDismissRun: (message: string) => void;
    readonly onShowStep?: (nodeId: string) => void;
  },
): Notice[] {
  const notices: Notice[] = [];
  if (registryError) {
    notices.push({
      key: noticeKey("authoring", "registry"),
      channel: "authoring",
      kind: "error",
      title: t("notice.registryFailed"),
      description:
        registryError instanceof Error ? registryError.message : undefined,
      dismissLabel: t("notice.dismiss"),
    });
  }
  if (persistenceError) {
    notices.push({
      key: noticeKey("authoring", "save", persistenceError),
      channel: "authoring",
      kind: "error",
      title: t("notice.saveFailed"),
      description: persistenceError,
      dismissLabel: t("notice.dismiss"),
      onDismiss: () => handlers.onDismissSave(persistenceError),
    });
  }
  if (runError) {
    notices.push({
      key: noticeKey("run", runError),
      channel: "run",
      kind: "error",
      title: runError,
      actions:
        runErrorNodeId && handlers.onShowStep
          ? [
              {
                label: t("failure.action.showStep"),
                onClick: () => handlers.onShowStep?.(runErrorNodeId),
              },
            ]
          : undefined,
      dismissLabel: t("notice.dismiss"),
      onDismiss: () => handlers.onDismissRun(runError),
    });
  }
  return notices;
}

/** A 10 s notice with Undo: Tidy up, engine connect or Delete. */
export function undoNotice({
  undo,
  key,
  title,
  onUndo,
  onDismiss,
}: {
  readonly undo: UndoNoticeKind;
  readonly key: string;
  readonly title: string;
  readonly onUndo: () => void;
  readonly onDismiss: () => void;
}): Notice {
  return {
    key: noticeKey("authoring", undo, key),
    channel: "authoring",
    kind: "undo",
    undo,
    title,
    actions: [{ label: t("notice.undo"), onClick: onUndo }],
    onDismiss,
  };
}

/** Linked-view feedback from an artifact card. */
export function linkedViewNotice(
  activity: ArtifactViewerActivity,
  handlers: { readonly onRetry?: () => void; readonly onDismiss?: () => void },
): Notice {
  const kind: NoticeKind =
    activity.state === "working"
      ? "progress"
      : activity.state === "success"
        ? "success"
        : "error";
  return {
    key: noticeKey("view", "linked"),
    channel: "view",
    kind,
    tone: activity.state === "working" ? "progress" : activity.state,
    eyebrow: t("notice.linkedView"),
    title: activity.title,
    description: activity.message,
    actions: handlers.onRetry
      ? [
          {
            label: t("notice.retry"),
            ariaLabel: t("notice.retryNamed", { title: activity.title }),
            onClick: handlers.onRetry,
          },
        ]
      : [],
    dismissLabel: handlers.onDismiss
      ? t("notice.dismissNamed", { title: activity.title })
      : undefined,
    onDismiss: handlers.onDismiss,
  };
}

/* ── The room banner ──────────────────────────────────────────────── */

export type RoomBannerState =
  | { readonly kind: "current" }
  | {
      readonly kind: "banner";
      readonly message: string;
      readonly retry: boolean;
      readonly reload: boolean;
    };

/**
 * The room channel: nothing while the graph is current (only the hidden
 * status), else the 36px banner with what can be done about it.
 */
export function roomBannerState(
  readiness: GraphReadinessState,
  status: ProjectRoomStatus,
  terminalReason: ProjectRoomTerminalReason | null,
): RoomBannerState {
  if (readiness === "current") return { kind: "current" };
  if (terminalReason === "protocol_incompatible") {
    return {
      kind: "banner",
      message: t("project.banner.outdated"),
      retry: false,
      reload: true,
    };
  }
  const stopped = status === "stopped" || terminalReason !== null;
  if (readiness === "stale") {
    return {
      kind: "banner",
      message: t("project.banner.stale"),
      retry: stopped,
      reload: true,
    };
  }
  return {
    kind: "banner",
    message: stopped
      ? t("project.banner.unavailable")
      : t("project.banner.connecting"),
    retry: stopped,
    reload: stopped,
  };
}

/**
 * Whether the panel already shows a Run's outcome (§7.4 rule 4): Steps holds
 * the failure and its action, Runs its row, so neither is toasted while one
 * of them is open.
 */
export function runOutcomeInView(panel: {
  readonly open: boolean;
  readonly view: string;
}): boolean {
  return panel.open && (panel.view === "steps" || panel.view === "runs");
}
