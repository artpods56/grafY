import { formatDate, formatRelative, t, type MessageKey } from "@/lib/i18n";
import type { Run, RunStatus } from "@/lib/api";

/**
 * The Runs panel's rows (§7.3), pure. Status words replace raw statuses, the
 * "what" names steps by their titles, and a person is "you" or "another
 * member": never a UUID, and never a read of `/members` (owner-only). The
 * starter's name arrives with B1 (`started_by`, slice 09).
 */

/** `cancelled` is in the domain even where an older schema omits it. */
export type RunStatusName = RunStatus | "cancelled";

export type RunTone = "working" | "done" | "failed" | "stopped";

const STATUS: Record<
  RunStatusName,
  { readonly key: MessageKey; readonly tone: RunTone }
> = {
  running: { key: "runs.status.working", tone: "working" },
  succeeded: { key: "runs.status.done", tone: "done" },
  failed: { key: "runs.status.failed", tone: "failed" },
  cancelled: { key: "runs.status.stopped", tone: "stopped" },
  interrupted: { key: "runs.status.interrupted", tone: "stopped" },
};

export type RunsScope = "graph" | "all";

export interface RunRow {
  readonly id: string;
  readonly active: boolean;
  readonly tone: RunTone;
  readonly statusWord: string;
  readonly what: string;
  /** Present in All-graphs scope. */
  readonly graphName: string | null;
  readonly by: string;
  readonly when: string;
  readonly duration: string | null;
  /** The day an Earlier row is grouped under. */
  readonly day: string;
  /** The steps it asked for (empty = all out of date). */
  readonly targetIds: readonly string[];
  readonly graphId: string;
  /** The raw error, kept only for Technical details. */
  readonly error: string | null;
}

export interface RunsModelInput {
  readonly runs: readonly Run[];
  readonly scope: RunsScope;
  readonly openGraphId: string | null;
  readonly currentUserId: string | null;
  readonly nodeTitles: Readonly<Record<string, string>>;
  readonly graphNames: Readonly<Record<string, string>>;
  readonly now: number;
}

export interface RunsModel {
  readonly now: readonly RunRow[];
  /** Earlier rows, by day, newest first. */
  readonly earlier: readonly {
    readonly day: string;
    readonly rows: readonly RunRow[];
  }[];
  readonly empty: boolean;
}

export function isActiveRun(run: Pick<Run, "status">): boolean {
  return run.status === "running";
}

/** "All out-of-date steps", "Read document", "Read document and 2 more". */
export function runWhat(
  run: Pick<Run, "targets" | "status" | "finished_at" | "created_at">,
  nodeTitles: Readonly<Record<string, string>>,
): string {
  if (run.targets.length === 0) return t("runs.what.all");
  const [first] = run.targets;
  const step = (first && nodeTitles[first.node_id]) ?? t("runs.what.unknown");
  if (run.targets.length === 1) return step;
  return t("runs.what.more", { count: run.targets.length - 1, step });
}

export function runBy(
  run: Pick<Run, "started_by_user_id">,
  currentUserId: string | null,
): string {
  if (
    run.started_by_user_id !== null &&
    run.started_by_user_id === currentUserId
  ) {
    return t("runs.by.you");
  }
  return t("runs.by.member");
}

/** "12 s", "3 min", "2 h"; null while still running. */
export function runDuration(
  run: Pick<Run, "created_at" | "finished_at">,
): string | null {
  if (run.finished_at === null) return null;
  const ms = Date.parse(run.finished_at) - Date.parse(run.created_at);
  if (!Number.isFinite(ms) || ms < 0) return null;
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return t("runs.duration.seconds", { count: seconds });
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return t("runs.duration.minutes", { count: minutes });
  return t("runs.duration.hours", { count: Math.round(minutes / 60) });
}

export function runRow(run: Run, input: Omit<RunsModelInput, "runs">): RunRow {
  const status = STATUS[run.status as RunStatusName] ?? STATUS.failed;
  return {
    id: run.id,
    active: isActiveRun(run),
    tone: status.tone,
    statusWord: t(status.key),
    what: runWhat(run, input.nodeTitles),
    graphName:
      input.scope === "all"
        ? (input.graphNames[run.graph_id] ?? t("runs.graph.other"))
        : null,
    by: runBy(run, input.currentUserId),
    when: formatRelative(run.created_at, input.now),
    duration: runDuration(run),
    day: formatDate(run.created_at),
    targetIds: run.targets
      .filter((target) => target.call_path.length === 0)
      .map((target) => target.node_id),
    graphId: run.graph_id,
    error: run.error,
  };
}

/**
 * Running now, then Earlier by day. "This graph" filters the 50 rows the list
 * returns until the route can page one Graph (B1).
 */
export function runsModel(input: RunsModelInput): RunsModel {
  const runs =
    input.scope === "graph" && input.openGraphId
      ? input.runs.filter((run) => run.graph_id === input.openGraphId)
      : input.runs;
  const rows = runs.map((run) => runRow(run, input));
  const now = rows.filter((row) => row.active);
  const earlier: { day: string; rows: RunRow[] }[] = [];
  for (const row of rows) {
    if (row.active) continue;
    const last = earlier.at(-1);
    if (last && last.day === row.day) last.rows.push(row);
    else earlier.push({ day: row.day, rows: [row] });
  }
  return { now, earlier, empty: rows.length === 0 };
}
