import {
  formatDate,
  formatDuration,
  formatElapsed,
  formatRelative,
  t,
  type MessageKey,
} from "@/lib/i18n";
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
  /** The Graph this Run was asked of, named in All-graphs scope only. */
  readonly graphName: string | null;
  readonly by: string;
  readonly when: string;
  readonly duration: string | null;
  /** Exact finished duration in ms (null while active or invalid timestamps). */
  readonly durationMs: number | null;
  /** Live elapsed duration string while active, null once finished. */
  readonly elapsed: string | null;
  readonly startedAtMs: number;
  readonly finishedAtMs: number | null;
  /** The day an Earlier row is grouped under. */
  readonly day: string;
  /** Empty = everything in the Run's scope. Null when a target is inside a call. */
  readonly targetIds: readonly string[] | null;
  /** The Graph this Run was asked of; null for the canvas or named steps. */
  readonly graphId: string | null;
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
  /** The Graph "This graph" lists. */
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
    readonly maxDurationMs: number;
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
  const step =
    (first?.call_path.length === 0 ? nodeTitles[first.node_id] : null) ??
    t("runs.what.unknown");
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

/** The failed step on the canvas; null when it ran inside a call. */
function failedStepId(run: Run): string | null {
  const step = run.error_detail?.step;
  if (step === null || typeof step !== "object") return null;
  const { node_id, call_path } = step as Record<string, unknown>;
  if (Array.isArray(call_path) && call_path.length > 0) return null;
  return typeof node_id === "string" ? node_id : null;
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
  const first = run.targets[0];
  const localFailure = run.error_detail?.step
    ? failedId !== null
    : !first?.call_path.length;
  const titles = localFailure ? nodeTitles : {};
  const name = failedId ?? first?.node_id;
  const copy = readFailureCopy(
    { code: run.error_code, detail: run.error_detail, message: run.error },
    {
      step: (name && titles[name]) ?? t("runs.what.unknown"),
      titleOf: (id) => titles[id],
    },
  );
  // A step that ran inside a call is not the one drawn on the canvas.
  return localFailure ? copy : { ...copy, engineNodeId: undefined };
}

/** Exact finished duration in ms; null while still running or invalid. */
export function runDurationMs(
  run: Pick<Run, "created_at" | "finished_at">,
): number | null {
  if (run.finished_at === null) return null;
  const ms = Date.parse(run.finished_at) - Date.parse(run.created_at);
  if (!Number.isFinite(ms) || ms < 0) return null;
  return ms;
}

/** "765ms", "3.5s", "12s", "2m 14s", "1h 3m"; null while still running. */
export function runDuration(
  run: Pick<Run, "created_at" | "finished_at">,
): string | null {
  const ms = runDurationMs(run);
  return ms === null ? null : formatDuration(ms);
}

/** How long an active Run has been going in whole seconds: "0s", "12s", "3m". */
export function runElapsed(run: Pick<Run, "created_at">, now: number): string {
  const ms = now - Date.parse(run.created_at);
  return formatElapsed(Number.isFinite(ms) && ms > 0 ? ms : 0);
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
  const active = isActiveRun(run);
  const startedAtMs = Date.parse(run.created_at);
  const finishedAtMs = run.finished_at ? Date.parse(run.finished_at) : null;
  const durationMs = runDurationMs(run);
  const { nodeTitles } = input;
  const graphId = run.scope_graph_id;
  return {
    id: run.id,
    active,
    tone: status.tone,
    statusWord: t(status.key),
    what: runWhat(run, nodeTitles),
    graphName:
      input.scope === "all" && graphId !== null
        ? (input.graphNames[graphId] ?? t("runs.graph.other"))
        : null,
    by: runBy(run, input.currentUserId),
    when: formatRelative(run.created_at, input.now),
    duration: durationMs === null ? null : formatDuration(durationMs),
    durationMs,
    elapsed: active ? runElapsed(run, input.now) : null,
    startedAtMs: Number.isFinite(startedAtMs) ? startedAtMs : input.now,
    finishedAtMs:
      finishedAtMs !== null && Number.isFinite(finishedAtMs)
        ? finishedAtMs
        : null,
    day: formatDate(run.created_at),
    targetIds: run.targets.every((target) => target.call_path.length === 0)
      ? run.targets.map((target) => target.node_id)
      : null,
    graphId,
    error: run.error,
    failure: runFailure(run, nodeTitles),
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
      ? input.runs.filter((run) => run.scope_graph_id === input.openGraphId)
      : input.runs;
  const rows = runs.map((run) => runRow(run, input));
  const now = rows.filter((row) => row.active);
  const earlier: { day: string; maxDurationMs: number; rows: RunRow[] }[] = [];
  for (const row of rows) {
    if (row.active) continue;
    const ms = row.durationMs ?? 0;
    const last = earlier.at(-1);
    if (last && last.day === row.day) {
      last.rows.push(row);
      if (ms > last.maxDurationMs) last.maxDurationMs = ms;
    } else {
      earlier.push({ day: row.day, maxDurationMs: ms, rows: [row] });
    }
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
  /** Completion timestamp in ms (`recorded_at`), when returned by history. */
  readonly recordedAtMs: number | null;
}

/**
 * The steps whose output a Run changed (§7.3 Expand): each step's newest
 * history entry recorded by that Run, in the order the steps are given.
 * Note: `created_at` includes queue time, history keeps at most 20 entries per
 * step, and already up-to-date steps record no entry.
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
        readonly recorded_at?: string;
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
    const parsed = entry.recorded_at
      ? Date.parse(entry.recorded_at)
      : Number.NaN;
    return [
      {
        nodeId: step.nodeId,
        title: nodeTitles[step.nodeId] ?? t("runs.what.unknown"),
        entryId: entry.id,
        current: entry.current,
        port: step.reviewPort,
        recordedAtMs: Number.isFinite(parsed) ? parsed : null,
      },
    ];
  });
}

/** Three crisp axis ticks for a run's completion timeline (0s, mid, end). */
export function timelineTicks(
  spanMs: number,
): readonly { readonly label: string; readonly pct: number }[] {
  if (!Number.isFinite(spanMs) || spanMs <= 0) {
    return [{ label: "0s", pct: 0 }];
  }
  return [
    { label: "0s", pct: 0 },
    { label: formatDuration(spanMs / 2), pct: 50 },
    { label: formatDuration(spanMs), pct: 100 },
  ];
}
