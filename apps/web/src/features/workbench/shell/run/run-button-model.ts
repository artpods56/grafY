import { t, type MessageKey } from "@/lib/i18n";

import type { InstanceStateName } from "@/lib/api";

import type { OwnRunState } from "../../execution/useRunExecution";
import type { PreflightBlock, RunPreflight } from "./run-preflight";

/**
 * The Run button (§7.1), as a pure function of the open Graph, its instance
 * states, the preflight and the Runs going on. Every surface (the wide bar,
 * the compact bar, the run strip, the menu) reads this one object.
 */

/** What an instance's state reads as for the Run count. */
export interface RunInstanceFacts {
  readonly state: InstanceStateName | "cancelling";
  readonly lastResultFingerprint: string | null;
  /** The last failure's code (B1), when the step failed. */
  readonly errorCode?: string | null;
}

export interface RunStepFacts {
  readonly id: string;
  readonly title: string;
  readonly isEngine: boolean;
}

/** Your Run's progress over the snapshot S taken when it started. */
export interface RunProgress {
  readonly done: number;
  readonly failed: number;
  readonly total: number;
  /** One mapped step working with item frames: its name and items. */
  readonly items: {
    readonly step: string;
    readonly done: number;
    readonly total: number;
  } | null;
}

export interface RunButtonInput {
  readonly steps: readonly RunStepFacts[];
  /** An explicit canvas graph is runnable even when its results are fresh. */
  readonly graph?: {
    readonly title: string;
    readonly targets: ReadonlySet<string>;
  } | null;
  readonly states: Readonly<Record<string, RunInstanceFacts>>;
  readonly preflight: RunPreflight | null;
  /** Your Run, while it is active. */
  readonly ownRun: {
    readonly runId: string;
    readonly targetName?: string;
    readonly progress: RunProgress;
    readonly stopping: boolean;
  } | null;
  /** Other active Runs in this Project, including this tab’s background Runs. */
  readonly others: {
    readonly starter?: string;
    readonly steps?: number;
    readonly count: number;
  } | null;
  /** `start_run`: without it the button is hidden. */
  readonly canStart: boolean;
  readonly draft: boolean;
  readonly saving: boolean;
}

export type RunButtonKind = "hidden" | "run" | "upToDate" | "stop" | "disabled";

export interface RunButtonModel {
  readonly kind: RunButtonKind;
  /** The visible label on a wide bar. */
  readonly label: string;
  /** The visible text on a compact bar. */
  readonly shortLabel: string;
  /** The full action, including the graph title when scoped. */
  readonly ariaLabel: string;
  readonly graphLabel?: string;
  /** Out-of-date (stale or failed) non-engine steps. */
  readonly count: number;
  /** Their ids, in canvas order. */
  readonly outOfDate: readonly string[];
  readonly tone: "primary" | "secondary" | "stop";
  readonly enabled: boolean;
  readonly reasonKey: MessageKey | null;
  /** The blockers an attempt to run this scope would hit. */
  readonly blocked: readonly PreflightBlock[];
  readonly progress: RunProgress | null;
  readonly runId: string | null;
  readonly targetName?: string;
  readonly othersCount: number;
  readonly othersLabel: string | null;
  /**
   * Steps whose last failure is `items_failed`, in canvas order: what Retry
   * failed pages runs again (`run.retryFailed`).
   */
  readonly retryFailed: readonly string[];
}

/** Whether a step needs to run: stale (with or without a result) or failed. */
export function isOutOfDate(facts: RunInstanceFacts | undefined): boolean {
  return facts?.state === "stale" || facts?.state === "failed";
}

/** The steps whose last failure is `items_failed`, in canvas order. */
export function itemsFailedSteps(
  steps: readonly RunStepFacts[],
  states: Readonly<Record<string, RunInstanceFacts>>,
): string[] {
  return steps
    .filter(
      (step) =>
        !step.isEngine &&
        states[step.id]?.state === "failed" &&
        states[step.id]?.errorCode === "items_failed",
    )
    .map((step) => step.id);
}

/** The steps Run would compute, in canvas order. */
export function outOfDateSteps(
  steps: readonly RunStepFacts[],
  states: Readonly<Record<string, RunInstanceFacts>>,
): string[] {
  return steps
    .filter((step) => !step.isEngine && isOutOfDate(states[step.id]))
    .map((step) => step.id);
}

/**
 * This tab's Run of one group of steps: the one asked of its Graph, or one that
 * named exactly these steps. Upstream steps in a progress snapshot never match.
 */
export function ownRunForTargets(
  runs: readonly OwnRunState[],
  targets: ReadonlySet<string>,
  graphId: string | null,
): OwnRunState | undefined {
  if (!targets.size) return;
  return runs.findLast((run) => {
    if (run.scope === "all") {
      return graphId !== null && run.scopeGraphId === graphId;
    }
    return (
      run.targets.length === targets.size &&
      run.targets.every(
        (target) =>
          target.call_path.length === 0 && targets.has(target.node_id),
      )
    );
  });
}

export function runButtonModel(input: RunButtonInput): RunButtonModel {
  const { graph } = input;
  const outOfDate = outOfDateSteps(
    graph
      ? input.steps.filter((step) => graph.targets.has(step.id))
      : input.steps,
    input.states,
  );
  const count = outOfDate.length;
  const othersCount = input.others?.count ?? 0;
  const othersLabel = !othersCount
    ? null
    : input.others?.starter && input.others.steps
      ? t("run.others", {
          name: input.others.starter,
          count: input.others.steps,
        })
      : t(input.ownRun ? "run.otherRuns" : "run.activeRuns", {
          count: othersCount,
        });
  const base = {
    count,
    outOfDate,
    blocked: input.preflight?.blocked ?? [],
    progress: null,
    othersLabel,
    othersCount,
    runId: null,
    reasonKey: null,
    retryFailed: itemsFailedSteps(input.steps, input.states),
    ...(graph
      ? { graphLabel: t("run.button.graph", { name: graph.title }) }
      : {}),
  };

  if (!input.canStart) {
    return {
      ...base,
      kind: "hidden",
      label: "",
      shortLabel: "",
      ariaLabel: "",
      tone: "secondary",
      enabled: false,
      reasonKey: "run.disabled.viewer",
      retryFailed: [],
    };
  }

  if (input.ownRun) {
    const { progress, stopping } = input.ownRun;
    const label = stopping
      ? t("run.stopping")
      : progress.items
        ? t("run.button.progressItems", {
            step: progress.items.step,
            done: progress.items.done,
            count: progress.items.total,
          })
        : t("run.button.progressSteps", {
            done: progress.done,
            count: progress.total,
          });
    const short = progress.items
      ? `${progress.items.done}/${progress.items.total}`
      : `${progress.done}/${progress.total}`;
    return {
      ...base,
      kind: "stop",
      runId: input.ownRun.runId,
      targetName: input.ownRun.targetName,
      label,
      shortLabel: short,
      ariaLabel: label,
      tone: "stop",
      enabled: !stopping,
      progress,
    };
  }

  if (graph && base.graphLabel) {
    const reasonKey = !graph.targets.size
      ? "run.disabled.noGraphSteps"
      : input.saving || input.draft
        ? "run.disabled.saving"
        : null;
    return {
      ...base,
      kind: reasonKey ? "disabled" : "run",
      label: base.graphLabel,
      shortLabel: t("run.button.plain"),
      ariaLabel: base.graphLabel,
      tone: reasonKey ? "secondary" : "primary",
      enabled: !reasonKey,
      reasonKey,
    };
  }
  const runLabel = t("run.button.label", { count: Math.max(count, 1) });
  if (input.draft && input.steps.length === 0) {
    return {
      ...base,
      kind: "disabled",
      label: t("run.button.plain"),
      shortLabel: t("run.button.plain"),
      ariaLabel: t("run.button.plain"),
      tone: "secondary",
      enabled: false,
      reasonKey: "run.disabled.draft",
    };
  }
  if (input.saving) {
    return {
      ...base,
      kind: "disabled",
      label: count > 0 ? runLabel : t("run.button.plain"),
      shortLabel: t("run.button.plain"),
      ariaLabel: count > 0 ? runLabel : t("run.button.plain"),
      tone: "secondary",
      enabled: false,
      reasonKey: "run.disabled.saving",
    };
  }
  if (count === 0) {
    return {
      ...base,
      kind: "upToDate",
      label: t("run.button.upToDate"),
      shortLabel: "",
      ariaLabel: t("run.button.upToDate"),
      tone: "secondary",
      enabled: true,
    };
  }
  return {
    ...base,
    kind: "run",
    label: runLabel,
    shortLabel: t("run.button.short", { count }),
    ariaLabel: runLabel,
    tone: "primary",
    enabled: true,
  };
}

/**
 * Progress over S, the out-of-date steps the Run set out to compute: done =
 * those now up to date, failed = those now failed.
 */
export function runProgress(
  snapshot: readonly string[],
  states: Readonly<Record<string, RunInstanceFacts>>,
  items: RunProgress["items"] = null,
): RunProgress {
  let done = 0;
  let failed = 0;
  for (const id of snapshot) {
    const state = states[id]?.state;
    if (state === "fresh") done += 1;
    else if (state === "failed") failed += 1;
  }
  return { done, failed, total: snapshot.length, items };
}

/**
 * The one mapped step working in your Run, with its items (§7.1: "■ Stop ·
 * Read document 57 of 200"). Null when no working step counts items, or when
 * more than one does. Only the text uses items. The line always counts steps
 * in the launch snapshot so it keeps the same denominator throughout a Run.
 */
export function workingItems(
  steps: readonly RunStepFacts[],
  states: Readonly<Record<string, RunInstanceFacts>>,
  snapshot: readonly string[],
  itemsOf: (
    nodeId: string,
  ) => { readonly done: number; readonly total: number } | null,
): RunProgress["items"] {
  let match: RunProgress["items"] = null;
  for (const step of steps) {
    if (step.isEngine || states[step.id]?.state !== "running") continue;
    if (snapshot.length > 0 && !snapshot.includes(step.id)) continue;
    const items = itemsOf(step.id);
    if (!items) continue;
    if (match) return null;
    match = { step: step.title, done: items.done, total: items.total };
  }
  return match;
}
