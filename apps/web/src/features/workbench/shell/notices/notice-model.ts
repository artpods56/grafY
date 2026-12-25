import { t } from "@/lib/i18n";

import type { ArtifactCardActivity } from "../../artifacts/artifact-interactions";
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

/** Minimum visible time in ms. Zero stays until closed. */
export const NOTICE_DURATION_MS: Readonly<Record<NoticeKind, number>> = {
  success: 4000,
  info: 6000,
  undo: 10_000,
  error: 0,
  progress: 0,
};

/** Visible slots before the person expands the stack. */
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
  readonly priority?: "low" | "high";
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
    notice.priority ?? "",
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

/** Allow a second per 16 characters, plus two seconds per action.
 * The ten-second Undo minimum already includes its button.
 */
function noticeDuration(
  kind: NoticeKind,
  copy: readonly unknown[],
  actionCount: number,
): number {
  const minimum = NOTICE_DURATION_MS[kind];
  if (!minimum) return 0;
  const text = copy
    .filter((part) => typeof part === "string" && part.length > 0)
    .join(" ");
  const reading = Math.ceil(text.length / 16) * 1000;
  const base = kind === "undo" ? 0 : minimum;
  return Math.max(minimum, Math.max(base, reading) + actionCount * 2000);
}

/** The toast options for one notice (actions capped at two). */
export function noticeToast(notice: Notice): NoticeToast {
  const actions = (notice.actions ?? []).slice(0, NOTICE_MAX_ACTIONS);
  return {
    id: notice.key,
    title: notice.title,
    description: notice.description,
    type: notice.kind,
    timeout: noticeDuration(
      notice.kind,
      [
        notice.eyebrow,
        notice.title,
        notice.description,
        ...actions.map((action) => action.label),
      ],
      actions.length,
    ),
    priority: notice.priority ?? (notice.kind === "error" ? "high" : "low"),
    data: {
      channel: notice.channel,
      kind: notice.kind,
      tone: notice.tone ?? noticeTone(notice.kind),
      eyebrow: notice.eyebrow,
      undo: notice.undo,
      actions,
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
  priority?: "low" | "high";
  actionProps?: { children?: unknown };
}

/** Only plain information can share an id based on its words. */
export function withNoticeDefaults<T extends OneOffToast>(options: T) {
  const kind = noticeKindOf(options.type);
  const data: Partial<NoticeData> = options.data ?? {};
  const actions = data.actions ?? [];
  const count = actions.length + (options.actionProps ? 1 : 0);
  const canDedupe = (kind === "success" || kind === "info") && count === 0;
  const words = [options.title, options.description]
    .map((part) => (typeof part === "string" ? part : ""))
    .join("|");
  const priority = options.priority ?? (kind === "error" ? "high" : "low");
  return {
    ...options,
    // Without an explicit id Base UI allocates one per operation.
    id: options.id ?? (canDedupe ? `notice:${kind}:${words}` : undefined),
    priority,
    timeout:
      options.timeout ??
      noticeDuration(
        kind,
        [
          data.eyebrow,
          options.title,
          options.description,
          ...actions.map((action) => action.label),
          options.actionProps?.children,
        ],
        count,
      ),
    data: {
      channel: null,
      kind,
      tone: noticeTone(kind),
      actions,
      dismissLabel: kind === "error" ? t("notice.dismiss") : undefined,
      ...data,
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
    readonly onRetrySave?: () => void;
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
      actions: handlers.onRetrySave
        ? [{ label: t("notice.retry"), onClick: handlers.onRetrySave }]
        : undefined,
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
  activity: ArtifactCardActivity,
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
