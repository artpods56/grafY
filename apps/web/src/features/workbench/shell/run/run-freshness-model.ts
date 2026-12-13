import { t } from "@/lib/i18n";

import {
  isOutOfDate,
  type RunButtonKind,
  type RunButtonModel,
  type RunInstanceFacts,
  type RunStepFacts,
} from "./run-button-model";

/**
 * Run in a View (#454): what is out of date and why, instead of a step count.
 * The Canvas keeps `Run 3 steps`; a View reads this object, built from the
 * same Run model so the two never disagree on what Update computes.
 */

/** Why a step's result no longer matches. */
export type StaleReason =
  "decisions" | "corrections" | "changed" | "failed" | "notRun";

/** What a person saved in this session that put a step out of date. */
export type SavedCause = "decisions" | "corrections";

/** A step's input, as far as whether it needs an engine. */
export interface StepInputFacts {
  readonly kind: string;
  readonly required?: boolean;
}

/** What a step's spec says about it beyond its inputs. */
export interface ExpensiveStepOptions {
  /** The operator calls out over HTTP (GeoNames, WFS). */
  readonly hasHttpEgress?: boolean;
}

/**
 * Whether a step calls out: to an engine (LLM, OCR) that has to be wired in, or
 * over HTTP. Saving decisions refreshes downstream on its own only when no such
 * step is on the way (`cheapDownstreamTargets`).
 */
export function isExpensiveStep(
  inputs: readonly StepInputFacts[],
  options?: ExpensiveStepOptions,
): boolean {
  if (options?.hasHttpEgress === true) return true;
  return inputs.some((input) => input.kind === "service" && input.required);
}

/** An open pane that draws a step's result, in pane order. */
export interface FreshnessPane {
  readonly nodeId: string;
  readonly title: string;
}

export interface FreshnessStep {
  readonly id: string;
  readonly title: string;
  readonly expensive: boolean;
  readonly reason: StaleReason;
}

export interface RunFreshnessInput {
  readonly run: RunButtonModel;
  readonly steps: readonly RunStepFacts[];
  readonly states: Readonly<Record<string, RunInstanceFacts>>;
  readonly expensive: ReadonlySet<string>;
  readonly panes: readonly FreshnessPane[];
  /** Steps put out of date by what the person saved in this session. */
  readonly saved: ReadonlyMap<string, SavedCause>;
}

export interface RunFreshness {
  /** The Run model's kind: `run` means something is out of date. */
  readonly kind: RunButtonKind;
  /** `Map and 1 other output out of date`, `Up to date`, or the Run label. */
  readonly label: string;
  /** The action beside the status. */
  readonly actionLabel: string;
  /** The accessible name of the action: what it covers. */
  readonly actionAriaLabel: string;
  /** What Update recomputes, in canvas order. */
  readonly steps: readonly FreshnessStep[];
}

export function staleReason(
  facts: RunInstanceFacts | undefined,
  saved: SavedCause | undefined,
): StaleReason | null {
  if (!isOutOfDate(facts)) return null;
  if (facts?.state === "failed") return "failed";
  if (facts?.lastResultFingerprint === null) return "notRun";
  return saved ?? "changed";
}

/** The pane header's sentence for why a result is out of date. */
export function staleReasonText(reason: StaleReason | null): string | null {
  switch (reason) {
    case "decisions":
      return t("run.freshness.reason.decisions");
    case "corrections":
      return t("run.freshness.reason.corrections");
    case "changed":
      return t("run.freshness.reason.changed");
    case "notRun":
      return t("run.freshness.reason.notRun");
    case "failed":
    case null:
      return null;
  }
}

/**
 * Records a save: its steps now read "from before your saved …" until they
 * are recomputed. A later save of the other kind takes the steps it touches.
 */
export function recordSaved(
  saved: ReadonlyMap<string, SavedCause>,
  ids: readonly string[],
  cause: SavedCause,
): ReadonlyMap<string, SavedCause> {
  if (ids.length === 0) return saved;
  const next = new Map(saved);
  for (const id of ids) next.set(id, cause);
  return next;
}

/**
 * The saved steps still waiting: one that started running is being
 * recomputed, so it no longer reads "from before your saved decisions".
 */
export function pruneSaved(
  saved: ReadonlyMap<string, SavedCause>,
  states: Readonly<Record<string, RunInstanceFacts>>,
): ReadonlyMap<string, SavedCause> {
  let changed = false;
  const next = new Map<string, SavedCause>();
  for (const [id, cause] of saved) {
    const state = states[id]?.state;
    if (state === "running" || state === "queued" || state === "cancelling") {
      changed = true;
      continue;
    }
    next.set(id, cause);
  }
  return changed ? next : saved;
}

/**
 * Names what is out of date: an open pane first, since that is what the person
 * is looking at, then the first step in canvas order.
 */
export function freshnessLabel(
  steps: readonly FreshnessStep[],
  panes: readonly FreshnessPane[],
): string {
  if (steps.length === 0) return t("run.button.upToDate");
  const staleIds = new Set(steps.map((step) => step.id));
  const pane = panes.find((item) => staleIds.has(item.nodeId));
  const name = pane?.title ?? steps[0]!.title;
  const others = steps.length - 1;
  if (others === 0) return t("run.freshness.one", { name });
  return t("run.freshness.many", { name, count: others });
}

export function runFreshness(input: RunFreshnessInput): RunFreshness {
  const { run } = input;
  const titles = new Map(input.steps.map((step) => [step.id, step.title]));
  const steps: FreshnessStep[] = run.outOfDate.map((id) => ({
    id,
    title: titles.get(id) ?? id,
    expensive: input.expensive.has(id),
    reason: staleReason(input.states[id], input.saved.get(id)) ?? "changed",
  }));
  const actionAriaLabel = t("run.freshness.updateAria", {
    count: steps.length,
  });
  // A draft with nothing in it, or Stop with its progress, keeps the Run
  // model's own words.
  const named =
    run.kind === "run" ||
    run.kind === "upToDate" ||
    (run.kind === "disabled" && steps.length > 0);
  const label = named ? freshnessLabel(steps, input.panes) : run.label;
  return {
    kind: run.kind,
    label,
    actionLabel: t("run.freshness.update"),
    actionAriaLabel,
    steps,
  };
}
