import { formatDate, formatRelative, t, type MessageKey } from "@/lib/i18n";
import type { Run, RunStatus } from "@/lib/api";

import { failureCopy, type FailureCopy } from "../../run/failure-copy";
import type { RunItemsProgress } from "../panel-module";
import { readFailureCopy } from "../../run/read-failure";

/**
 * The Runs panel's rows (§7.3), pure. Status words replace raw statuses, the
 * "what" names steps by their titles, and a person is "you", their name from
 * `started_by` (resolved by the server, B1), or "a former member": never a
 * UUID, and never a read of `/members` (owner-only). A failed Run carries its
 * outcome sentence from `error_code` (§7.4).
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
  /** The outcome sentence and its action, for a failed or interrupted Run. */
  readonly failure: FailureCopy | null;
  /** The first failed step (`error_detail.step.node_id`), when named. */
  readonly failedNodeId: string | null;
  /** While working: each mapped step's items, "57 of 200 pages · 3 min". */
  readonly items: readonly RunRowItems[];
}

export interface RunRowItems extends RunItemsProgress {
  readonly label: string;
}

export interface RunsModelInput {
  readonly runs: readonly Run[];
  readonly scope: RunsScope;
  readonly openGraphId: string | null;
  readonly currentUserId: string | null;
  readonly nodeTitles: Readonly<Record<string, string>>;
  readonly graphNames: Readonly<Record<string, string>>;
  readonly now: number;
  /** The working mapped steps of each active Run, from the room (§7.2). */
  readonly itemsByRun?: ReadonlyMap<string, readonly RunItemsProgress[]>;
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
  run: Pick<Run, "started_by_user_id"> & {
    readonly started_by?: Run["started_by"];
  },
  currentUserId: string | null,
): string {
  const starterId = run.started_by?.id ?? run.started_by_user_id;
  if (starterId !== null && starterId === currentUserId) {
    return t("runs.by.you");
  }
  if (run.started_by) {
    return run.started_by.display_name
      ? t("runs.by.name", { name: run.started_by.display_name })
      : t("runs.by.former");
  }
  return t("runs.by.member");
}

function failedStepId(run: Run): string | null {
  const step = run.error_detail?.step;
  if (step === null || typeof step !== "object") return null;
  const nodeId = (step as Record<string, unknown>).node_id;
  return typeof nodeId === "string" ? nodeId : null;
}

/** The outcome sentence of a Run that did not finish well. */
export function runFailure(
  run: Run,
  nodeTitles: Readonly<Record<string, string>>,
): FailureCopy | null {
  if (run.status === "interrupted") {
    return failureCopy({ code: "interrupted", step: "" });
  }
  if (run.status !== "failed") return null;
  const failedId = failedStepId(run);
  const firstTarget = run.targets[0]?.node_id;
  const step =
    (failedId && nodeTitles[failedId]) ??
    (firstTarget && nodeTitles[firstTarget]) ??
    t("runs.what.unknown");
  return readFailureCopy(
    { code: run.error_code, detail: run.error_detail, message: run.error },
    { step, titleOf: (id) => nodeTitles[id] },
  );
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

/** How long an active Run has been going: "12 s", "3 min" (no ETA). */
export function runElapsed(run: Pick<Run, "created_at">, now: number): string {
  const ms = now - Date.parse(run.created_at);
  const seconds = Number.isFinite(ms) ? Math.max(1, Math.round(ms / 1000)) : 1;
  if (seconds < 60) return t("runs.duration.seconds", { count: seconds });
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return t("runs.duration.minutes", { count: minutes });
  return t("runs.duration.hours", { count: Math.round(minutes / 60) });
}

/** "57 of 200 pages · 3 min" for each working mapped step of an active Run. */
export function runItems(
  run: Run,
  input: Pick<RunsModelInput, "itemsByRun" | "now">,
): RunRowItems[] {
  if (!isActiveRun(run)) return [];
  const steps = input.itemsByRun?.get(run.id) ?? [];
  if (steps.length === 0) return [];
  const elapsed = runElapsed(run, input.now);
  return steps.map((step) => ({
    ...step,
    label: t("runs.progress", { done: step.done, count: step.total, elapsed }),
  }));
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
    failure: runFailure(run, input.nodeTitles),
    failedNodeId: failedStepId(run),
    items: runItems(run, input),
  };
}

/**
 * Running now, then Earlier by day. "This graph" asks the route for one
 * Graph's Runs (`graph_id`); the filter here only keeps a stale page honest
 * while the scope switches.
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

/** A step whose output this Run changed (B7 `run_id`), and how to reach it. */
export interface ChangedStep {
  readonly nodeId: string;
  readonly title: string;
  /** The history entry this Run recorded. */
  readonly entryId: string;
  /** It is still the output the step shows (no Compare with now). */
  readonly current: boolean;
  /** The output Review opens; null when it has no reviewable output. */
  readonly port: string | null;
}

/**
 * The steps whose output a Run changed (§7.3 Expand): each step's newest
 * history entry recorded by that Run, in the order the steps are given.
 */
export function changedSteps(
  runId: string,
  steps: readonly {
    readonly nodeId: string;
    readonly reviewPort: string | null;
  }[],
  historyByNode: Readonly<
    Record<
      string,
      readonly {
        readonly id: string;
        readonly run_id: string | null;
        readonly current: boolean;
      }[]
    >
  >,
  nodeTitles: Readonly<Record<string, string>>,
): ChangedStep[] {
  return steps.flatMap((step) => {
    const entry = historyByNode[step.nodeId]?.find(
      (candidate) => candidate.run_id === runId,
    );
    if (!entry) return [];
    return [
      {
        nodeId: step.nodeId,
        title: nodeTitles[step.nodeId] ?? t("runs.what.unknown"),
        entryId: entry.id,
        current: entry.current,
        port: step.reviewPort,
      },
    ];
  });
}
