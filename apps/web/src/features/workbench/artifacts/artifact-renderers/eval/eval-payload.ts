/**
 * Evaluation artifact payloads (`eval.item_result@1`, `eval.summary@1`,
 * `eval.comparison@1`) as the canvas reads them, and the words and numbers a
 * scorecard prints for them.
 *
 * The shapes follow `libs/core/src/grafy_core/eval_contracts.py`. Parsing is
 * lenient where the card can do without a field (subject refs, aggregables,
 * per-item rows) and strict where it cannot (the primary metric and its
 * values): a payload the card cannot present reads back as `null`, never a
 * throw.
 */

import { formatPercent, LOCALE } from "@/lib/i18n";

import { record } from "../payload";

export type MetricDirection =
  "higher_is_better" | "lower_is_better" | "neutral";
export type MetricUnit =
  "ratio" | "percent" | "count" | "distance_km" | "seconds" | "raw";

export interface MetricValue {
  readonly value: number;
  readonly direction: MetricDirection;
  readonly unit: MetricUnit;
  readonly title: string | null;
}

export interface EvalItemResult {
  readonly evaluator: string;
  readonly scorer: string;
  readonly item_key: string;
  readonly item_label: string | null;
  readonly primary_metric: string;
  readonly metrics: Readonly<Record<string, MetricValue>>;
  readonly passed: boolean | null;
  readonly error_summary: string | null;
}

export interface MacroMetricStats {
  readonly mean: number;
  readonly median: number;
  readonly min: number;
  readonly max: number;
  readonly std: number;
  readonly count: number;
  readonly direction: MetricDirection;
  readonly unit: MetricUnit;
  readonly title: string | null;
}

export interface EvalSummaryItem {
  readonly item_key: string;
  readonly item_label: string | null;
  readonly primary_value: number;
  readonly metrics: Readonly<Record<string, number>>;
  readonly passed: boolean | null;
  readonly error_summary: string | null;
}

export interface ClassMetrics {
  readonly label: string;
  readonly support: number;
  readonly tp: number;
  readonly fp: number;
  readonly fn: number;
  readonly precision: number;
  readonly recall: number;
  readonly f1: number;
}

export interface ConfusionMatrixSummary {
  readonly labels: readonly string[];
  readonly counts: readonly (readonly number[])[];
  readonly per_class: readonly ClassMetrics[];
  readonly accuracy: number;
  readonly macro_f1: number;
  readonly micro_f1: number;
}

export interface EvalSummary {
  readonly run_label: string;
  readonly evaluator: string;
  readonly scorer: string;
  readonly item_count: number;
  readonly primary_metric: string;
  readonly micro_metrics: Readonly<Record<string, MetricValue>>;
  readonly macro_metrics: Readonly<Record<string, MacroMetricStats>>;
  readonly pass_count: number | null;
  readonly pass_rate: number | null;
  readonly confusion_matrices: Readonly<Record<string, ConfusionMatrixSummary>>;
  readonly worst_items: readonly EvalSummaryItem[];
  readonly items: readonly EvalSummaryItem[];
}

export interface EvalCandidateSummary {
  readonly label: string;
  readonly evaluator: string;
  readonly scorer: string;
  readonly item_count: number;
  readonly primary_metric: string;
  readonly metrics: Readonly<Record<string, MetricValue>>;
  readonly deltas_vs_baseline: Readonly<Record<string, number>>;
  readonly pass_rate: number | null;
}

export interface PairedItemDelta {
  readonly item_key: string;
  readonly item_label: string | null;
  readonly baseline_value: number;
  readonly candidate_label: string;
  readonly candidate_value: number;
  readonly delta: number;
  readonly improved: boolean;
}

export interface WinTieLoss {
  readonly wins: number;
  readonly ties: number;
  readonly losses: number;
}

export interface EvalComparison {
  readonly baseline_label: string;
  readonly primary_metric: string;
  readonly primary_direction: MetricDirection;
  readonly metric_names: readonly string[];
  readonly candidates: readonly EvalCandidateSummary[];
  readonly best_by_metric: Readonly<Record<string, string>>;
  readonly paired_item_count: number;
  readonly win_tie_loss: Readonly<Record<string, WinTieLoss>>;
  readonly top_improvements: readonly PairedItemDelta[];
  readonly top_regressions: readonly PairedItemDelta[];
}

// --- Field readers -----------------------------------------------------------

const DIRECTIONS: readonly MetricDirection[] = [
  "higher_is_better",
  "lower_is_better",
  "neutral",
];
const UNITS: readonly MetricUnit[] = [
  "ratio",
  "percent",
  "count",
  "distance_km",
  "seconds",
  "raw",
];

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function optionalText(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function optionalBool(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function direction(
  value: unknown,
  fallback: MetricDirection,
): MetricDirection | null {
  if (value === undefined) return fallback;
  return DIRECTIONS.find((known) => known === value) ?? null;
}

function unit(value: unknown, fallback: MetricUnit): MetricUnit | null {
  if (value === undefined) return fallback;
  return UNITS.find((known) => known === value) ?? null;
}

/** Every entry parsed, or `null` when any entry does not parse. */
function recordOf<T>(
  value: unknown,
  parse: (entry: unknown) => T | null,
): Record<string, T> | null {
  const raw = record(value);
  if (!raw) return null;
  const parsed: Record<string, T> = {};
  for (const [key, entry] of Object.entries(raw)) {
    const item = parse(entry);
    if (item === null) return null;
    parsed[key] = item;
  }
  return parsed;
}

/** Every element parsed, or `null` when any element does not parse. */
function listOf<T>(
  value: unknown,
  parse: (entry: unknown) => T | null,
): T[] | null {
  if (!Array.isArray(value)) return null;
  const parsed: T[] = [];
  for (const entry of value) {
    const item = parse(entry);
    if (item === null) return null;
    parsed.push(item);
  }
  return parsed;
}

/** An optional collection: absent reads as empty, malformed as `null`. */
function withDefault<T>(
  value: unknown,
  parse: (value: unknown) => T | null,
  empty: T,
) {
  return value === undefined ? empty : parse(value);
}

function parseMetricValue(raw: unknown): MetricValue | null {
  const value = record(raw);
  if (!value) return null;
  const number = finite(value.value);
  const metricDirection = direction(value.direction, "higher_is_better");
  const metricUnit = unit(value.unit, "raw");
  if (number === null || !metricDirection || !metricUnit) return null;
  return {
    value: number,
    direction: metricDirection,
    unit: metricUnit,
    title: optionalText(value.title),
  };
}

function parseMacroStats(raw: unknown): MacroMetricStats | null {
  const value = record(raw);
  if (!value) return null;
  const mean = finite(value.mean);
  const median = finite(value.median);
  const min = finite(value.min);
  const max = finite(value.max);
  const std = finite(value.std);
  const items = count(value.count);
  const metricDirection = direction(value.direction, "higher_is_better");
  const metricUnit = unit(value.unit, "raw");
  if (
    mean === null ||
    median === null ||
    min === null ||
    max === null ||
    std === null ||
    items === null ||
    !metricDirection ||
    !metricUnit
  ) {
    return null;
  }
  return {
    mean,
    median,
    min,
    max,
    std,
    count: items,
    direction: metricDirection,
    unit: metricUnit,
    title: optionalText(value.title),
  };
}

function parseSummaryItem(raw: unknown): EvalSummaryItem | null {
  const value = record(raw);
  if (!value) return null;
  const itemKey = text(value.item_key);
  const primaryValue = finite(value.primary_value);
  const metrics = withDefault(value.metrics, (m) => recordOf(m, finite), {});
  if (!itemKey || primaryValue === null || !metrics) return null;
  return {
    item_key: itemKey,
    item_label: optionalText(value.item_label),
    primary_value: primaryValue,
    metrics,
    passed: optionalBool(value.passed),
    error_summary: optionalText(value.error_summary),
  };
}

function parseClassMetrics(raw: unknown): ClassMetrics | null {
  const value = record(raw);
  if (!value) return null;
  const label = text(value.label);
  const support = count(value.support);
  const tp = count(value.tp);
  const fp = count(value.fp);
  const fn = count(value.fn);
  const precision = finite(value.precision);
  const recall = finite(value.recall);
  const f1 = finite(value.f1);
  if (
    !label ||
    support === null ||
    tp === null ||
    fp === null ||
    fn === null ||
    precision === null ||
    recall === null ||
    f1 === null
  ) {
    return null;
  }
  return { label, support, tp, fp, fn, precision, recall, f1 };
}

function parseConfusionMatrix(raw: unknown): ConfusionMatrixSummary | null {
  const value = record(raw);
  if (!value) return null;
  const labels = listOf(value.labels, text);
  const counts = listOf(value.counts, (row) => listOf(row, count));
  const perClass = withDefault(
    value.per_class,
    (list) => listOf(list, parseClassMetrics),
    [],
  );
  const accuracy = finite(value.accuracy);
  const macroF1 = finite(value.macro_f1);
  const microF1 = finite(value.micro_f1);
  if (
    !labels ||
    !counts ||
    !perClass ||
    accuracy === null ||
    macroF1 === null ||
    microF1 === null
  ) {
    return null;
  }
  // A grid the card would draw ragged is not a confusion matrix.
  if (
    counts.length !== labels.length ||
    counts.some((row) => row.length !== labels.length)
  ) {
    return null;
  }
  return {
    labels,
    counts,
    per_class: perClass,
    accuracy,
    macro_f1: macroF1,
    micro_f1: microF1,
  };
}

function parseCandidate(raw: unknown): EvalCandidateSummary | null {
  const value = record(raw);
  if (!value) return null;
  const label = text(value.label);
  const evaluator = text(value.evaluator);
  const scorer = text(value.scorer);
  const itemCount = count(value.item_count);
  const primaryMetric = text(value.primary_metric);
  const metrics = recordOf(value.metrics, parseMetricValue);
  const deltas = withDefault(
    value.deltas_vs_baseline,
    (d) => recordOf(d, finite),
    {},
  );
  if (
    !label ||
    !evaluator ||
    !scorer ||
    itemCount === null ||
    !primaryMetric ||
    !metrics ||
    !deltas
  ) {
    return null;
  }
  return {
    label,
    evaluator,
    scorer,
    item_count: itemCount,
    primary_metric: primaryMetric,
    metrics,
    deltas_vs_baseline: deltas,
    pass_rate: finite(value.pass_rate),
  };
}

function parsePairedDelta(raw: unknown): PairedItemDelta | null {
  const value = record(raw);
  if (!value) return null;
  const itemKey = text(value.item_key);
  const baselineValue = finite(value.baseline_value);
  const candidateLabel = text(value.candidate_label);
  const candidateValue = finite(value.candidate_value);
  const delta = finite(value.delta);
  if (
    !itemKey ||
    baselineValue === null ||
    !candidateLabel ||
    candidateValue === null ||
    delta === null ||
    typeof value.improved !== "boolean"
  ) {
    return null;
  }
  return {
    item_key: itemKey,
    item_label: optionalText(value.item_label),
    baseline_value: baselineValue,
    candidate_label: candidateLabel,
    candidate_value: candidateValue,
    delta,
    improved: value.improved,
  };
}

function parseWinTieLoss(raw: unknown): WinTieLoss | null {
  const value = record(raw);
  if (!value) return null;
  const wins = count(value.wins);
  const ties = count(value.ties);
  const losses = count(value.losses);
  if (wins === null || ties === null || losses === null) return null;
  return { wins, ties, losses };
}

// --- Payload parsers ---------------------------------------------------------

export function parseEvalItemResult(raw: unknown): EvalItemResult | null {
  const value = record(raw);
  if (!value) return null;
  const evaluator = text(value.evaluator);
  const scorer = text(value.scorer);
  const itemKey = text(value.item_key);
  const primaryMetric = text(value.primary_metric);
  const metrics = recordOf(value.metrics, parseMetricValue);
  if (!evaluator || !scorer || !itemKey || !primaryMetric || !metrics) {
    return null;
  }
  if (!(primaryMetric in metrics)) return null;
  return {
    evaluator,
    scorer,
    item_key: itemKey,
    item_label: optionalText(value.item_label),
    primary_metric: primaryMetric,
    metrics,
    passed: optionalBool(value.passed),
    error_summary: optionalText(value.error_summary),
  };
}

export function parseEvalSummary(raw: unknown): EvalSummary | null {
  const value = record(raw);
  if (!value) return null;
  const runLabel = text(value.run_label);
  const evaluator = text(value.evaluator);
  const scorer = text(value.scorer);
  const itemCount = count(value.item_count);
  const primaryMetric = text(value.primary_metric);
  const micro = withDefault(
    value.micro_metrics,
    (m) => recordOf(m, parseMetricValue),
    {},
  );
  const macro = recordOf(value.macro_metrics, parseMacroStats);
  const matrices = withDefault(
    value.confusion_matrices,
    (m) => recordOf(m, parseConfusionMatrix),
    {},
  );
  const worst = withDefault(
    value.worst_items,
    (list) => listOf(list, parseSummaryItem),
    [],
  );
  const items = withDefault(
    value.items,
    (list) => listOf(list, parseSummaryItem),
    [],
  );
  if (
    !runLabel ||
    !evaluator ||
    !scorer ||
    itemCount === null ||
    !primaryMetric ||
    !micro ||
    !macro ||
    !matrices ||
    !worst ||
    !items
  ) {
    return null;
  }
  return {
    run_label: runLabel,
    evaluator,
    scorer,
    item_count: itemCount,
    primary_metric: primaryMetric,
    micro_metrics: micro,
    macro_metrics: macro,
    pass_count: count(value.pass_count),
    pass_rate: finite(value.pass_rate),
    confusion_matrices: matrices,
    worst_items: worst,
    items,
  };
}

export function parseEvalComparison(raw: unknown): EvalComparison | null {
  const value = record(raw);
  if (!value) return null;
  const baselineLabel = text(value.baseline_label);
  const primaryMetric = text(value.primary_metric);
  const primaryDirection =
    value.primary_direction === undefined
      ? null
      : direction(value.primary_direction, "higher_is_better");
  const metricNames = listOf(value.metric_names, text);
  const candidates = listOf(value.candidates, parseCandidate);
  const best = withDefault(value.best_by_metric, (m) => recordOf(m, text), {});
  const pairedCount = count(value.paired_item_count);
  const winTieLoss = withDefault(
    value.win_tie_loss,
    (m) => recordOf(m, parseWinTieLoss),
    {},
  );
  const improvements = withDefault(
    value.top_improvements,
    (list) => listOf(list, parsePairedDelta),
    [],
  );
  const regressions = withDefault(
    value.top_regressions,
    (list) => listOf(list, parsePairedDelta),
    [],
  );
  if (
    !baselineLabel ||
    !primaryMetric ||
    !primaryDirection ||
    !metricNames?.length ||
    !candidates?.length ||
    !best ||
    pairedCount === null ||
    !winTieLoss ||
    !improvements ||
    !regressions
  ) {
    return null;
  }
  return {
    baseline_label: baselineLabel,
    primary_metric: primaryMetric,
    primary_direction: primaryDirection,
    metric_names: metricNames,
    candidates,
    best_by_metric: best,
    paired_item_count: pairedCount,
    win_tie_loss: winTieLoss,
    top_improvements: improvements,
    top_regressions: regressions,
  };
}

// --- Formatting --------------------------------------------------------------

export function formatMetricValue(
  value: number,
  metricUnit: MetricUnit,
): string {
  function decimal(digits: number) {
    // Preserve a small non-zero measurement when the normal precision would hide it.
    if (value !== 0 && Math.abs(value) < 0.5 * 10 ** -digits) {
      return new Intl.NumberFormat(LOCALE, {
        maximumSignificantDigits: 2,
      }).format(value);
    }
    return value.toFixed(digits);
  }
  switch (metricUnit) {
    case "ratio":
      return formatPercent(value, 1);
    case "percent":
      return formatPercent(value / 100, 1);
    case "count":
      return Number.isInteger(value)
        ? Math.round(value).toString()
        : decimal(1);
    case "distance_km":
      return `${decimal(2)} km`;
    case "seconds":
      return `${decimal(2)}s`;
    case "raw":
      return Number.isInteger(value) ? String(value) : decimal(3);
  }
}

/** Numerical noise is neutral in both the text and the colour. */
const DELTA_EPSILON = 1e-9;

export function formatMetricDelta(
  delta: number,
  metricUnit: MetricUnit,
): string {
  if (Math.abs(delta) < DELTA_EPSILON) return formatMetricValue(0, metricUnit);
  const magnitude = formatMetricValue(Math.abs(delta), metricUnit);
  return (delta < 0 ? "-" : "+") + magnitude;
}

export type DeltaSentiment = "positive" | "negative" | "neutral";

/** Whether a change is good news for a metric read in its own direction. */
export function deltaSentiment(
  delta: number,
  metricDirection: MetricDirection,
): DeltaSentiment {
  if (Math.abs(delta) < DELTA_EPSILON || metricDirection === "neutral")
    return "neutral";
  if (metricDirection === "higher_is_better") {
    return delta > 0 ? "positive" : "negative";
  }
  return delta < 0 ? "positive" : "negative";
}

const ACRONYMS: Readonly<Record<string, string>> = {
  f1: "F1",
  cer: "CER",
  wer: "WER",
  iou: "IoU",
  km: "km",
};

/** A metric's name for a person: its title, else its key in words. */
export function humanMetricName(key: string, title?: string | null): string {
  if (title && title.trim()) return title;
  const words = key.split("_").filter(Boolean);
  if (!words.length) return key;
  return words
    .map((word, index) => {
      const acronym = ACRONYMS[word.toLowerCase()];
      if (acronym) return acronym;
      return index === 0 ? word.charAt(0).toUpperCase() + word.slice(1) : word;
    })
    .join(" ");
}
