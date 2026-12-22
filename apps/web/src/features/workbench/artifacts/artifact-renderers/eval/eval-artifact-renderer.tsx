"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import useSWR from "swr";

import { type ArtifactPreviewKind } from "@/lib/api";
import { artifactInlineContentUrl } from "@/lib/api/artifacts";
import { ApiError } from "@/lib/api/client";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { PreviewSkeleton } from "../../preview-skeleton";
import {
  deltaSentiment,
  formatMetricDelta,
  formatMetricValue,
  humanMetricName,
  parseEvalComparison,
  parseEvalItemResult,
  parseEvalSummary,
  type ConfusionMatrixSummary,
  type DeltaSentiment,
  type EvalComparison,
  type EvalItemResult,
  type EvalSummary,
  type MetricDirection,
  type MetricUnit,
  type PairedItemDelta,
} from "./eval-payload";

/** The three preview kinds an evaluation artifact presents as. */
export type EvalPreviewKind = Extract<
  ArtifactPreviewKind,
  "eval-result" | "eval-summary" | "eval-comparison"
>;

const MONO = "ui-monospace, SFMono-Regular, Menlo, monospace";
/** Small type fades as the canvas zooms out; the KPI figure holds longer. */
const INK = "var(--cell-micro-text-opacity, 1)";

/** How many metric chips a strip shows before the rest stay in the payload. */
const MAX_CHIPS = 8;
/** How many rows each paired-delta list shows. */
const MAX_PAIRED_ROWS = 5;

const s = stylex.create({
  root: {
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    boxSizing: "border-box",
    minWidth: 0,
    padding: "8px 10px",
    color: tokens.colorText,
    fontSize: "10px",
    lineHeight: 1.4,
    fontVariantNumeric: "tabular-nums",
  },
  viewport: {
    width: "100%",
    overflow: "auto",
    overscrollBehavior: "contain",
    boxSizing: "border-box",
  },
  status: {
    opacity: INK,
    display: "grid",
    placeItems: "center",
    height: "100%",
    padding: "12px",
    boxSizing: "border-box",
    color: tokens.colorMuted,
    fontSize: "10px",
    textAlign: "center",
  },
  // --- KPI header ---
  kpiRow: {
    display: "flex",
    alignItems: "flex-end",
    justifyContent: "space-between",
    gap: "8px",
    minWidth: 0,
  },
  kpi: {
    display: "flex",
    flexDirection: "column",
    gap: "1px",
    minWidth: 0,
  },
  kpiLabel: {
    opacity: INK,
    color: tokens.colorMuted,
    fontSize: "9px",
    fontWeight: 600,
    letterSpacing: "0.04em",
    textTransform: "uppercase",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  kpiValue: {
    opacity: "var(--cell-headline-opacity, 1)",
    color: tokens.colorTextEmphasis,
    fontFamily: MONO,
    fontSize: "20px",
    fontWeight: 600,
    lineHeight: 1.1,
    letterSpacing: "-0.01em",
  },
  kpiAside: {
    opacity: INK,
    color: tokens.colorMuted,
    fontFamily: MONO,
    fontSize: "9.5px",
  },
  kpiStrip: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "flex-end",
    gap: "4px 14px",
  },
  runLabel: {
    opacity: INK,
    color: tokens.colorTextEmphasis,
    fontSize: "11px",
    fontWeight: 600,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    minWidth: 0,
  },
  // --- pills and chips ---
  pill: {
    opacity: INK,
    flexShrink: 0,
    padding: "1px 7px",
    borderRadius: "999px",
    borderWidth: "1px",
    borderStyle: "solid",
    fontSize: "9px",
    fontWeight: 600,
    letterSpacing: "0.03em",
    textTransform: "uppercase",
  },
  pillPass: {
    color: tokens.colorSuccess,
    borderColor: `color-mix(in srgb, ${tokens.colorSuccess} 40%, transparent)`,
    backgroundColor: `color-mix(in srgb, ${tokens.colorSuccess} 11%, transparent)`,
  },
  pillFail: {
    color: tokens.colorDanger,
    borderColor: `color-mix(in srgb, ${tokens.colorDanger} 40%, transparent)`,
    backgroundColor: `color-mix(in srgb, ${tokens.colorDanger} 11%, transparent)`,
  },
  chips: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(84px, 1fr))",
    gap: "4px",
  },
  chip: {
    display: "flex",
    flexDirection: "column",
    gap: "1px",
    minWidth: 0,
    padding: "3px 6px",
    borderRadius: tokens.radiusSm,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    backgroundColor: tokens.colorSurfaceRaised,
  },
  chipLabel: {
    opacity: INK,
    color: tokens.colorMuted,
    fontSize: "9px",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  chipValue: {
    opacity: INK,
    color: tokens.colorText,
    fontFamily: MONO,
    fontSize: "10.5px",
    fontWeight: 600,
  },
  delta: {
    opacity: INK,
    flexShrink: 0,
    marginLeft: "4px",
    padding: "0 4px",
    borderRadius: "4px",
    fontFamily: MONO,
    fontSize: "9px",
    fontWeight: 600,
    whiteSpace: "nowrap",
  },
  deltaPositive: {
    color: tokens.colorSuccess,
    backgroundColor: `color-mix(in srgb, ${tokens.colorSuccess} 12%, transparent)`,
  },
  deltaNegative: {
    color: tokens.colorDanger,
    backgroundColor: `color-mix(in srgb, ${tokens.colorDanger} 12%, transparent)`,
  },
  deltaNeutral: {
    color: tokens.colorMuted,
    backgroundColor: tokens.colorSurfaceRaised,
  },
  textPositive: { color: tokens.colorSuccess },
  textNegative: { color: tokens.colorDanger },
  callout: {
    opacity: INK,
    margin: 0,
    padding: "5px 7px",
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.colorSurfaceSunken,
    color: tokens.colorMuted,
    fontSize: "9.5px",
    overflowWrap: "anywhere",
  },
  caption: {
    opacity: INK,
    display: "flex",
    gap: "6px",
    minWidth: 0,
    marginTop: "auto",
    color: tokens.colorSubtle,
    fontSize: "9px",
  },
  captionItem: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    minWidth: 0,
  },
  captionMono: { fontFamily: MONO, flexShrink: 0 },
  // --- sections ---
  section: {
    display: "flex",
    flexDirection: "column",
    gap: "4px",
    minWidth: 0,
  },
  sectionHead: {
    opacity: INK,
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: "8px",
    paddingBottom: "2px",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
  },
  sectionTitle: {
    color: tokens.colorMuted,
    fontSize: "9px",
    fontWeight: 600,
    letterSpacing: "0.05em",
    textTransform: "uppercase",
  },
  sectionMeta: {
    color: tokens.colorSubtle,
    fontFamily: MONO,
    fontSize: "9px",
  },
  scrollX: { overflowX: "auto", minWidth: 0 },
  // --- tables ---
  table: {
    opacity: INK,
    width: "100%",
    borderCollapse: "collapse",
    fontSize: "9.5px",
  },
  th: {
    padding: "3px 6px",
    color: tokens.colorMuted,
    fontSize: "9px",
    fontWeight: 600,
    textAlign: "right",
    whiteSpace: "nowrap",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorBorder,
  },
  td: {
    padding: "3px 6px",
    fontFamily: MONO,
    textAlign: "right",
    whiteSpace: "nowrap",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
  },
  leading: {
    textAlign: "left",
    fontFamily: "inherit",
    maxWidth: "140px",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  wrapCell: {
    whiteSpace: "normal",
    fontFamily: "inherit",
    textAlign: "left",
    color: tokens.colorMuted,
    minWidth: "120px",
    overflowWrap: "anywhere",
  },
  winner: {
    color: tokens.colorTextEmphasis,
    fontWeight: 700,
    backgroundColor: tokens.colorAccentSoft,
  },
  baselineTag: {
    marginLeft: "5px",
    padding: "0 4px",
    borderRadius: "4px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: tokens.colorBorderStrong,
    color: tokens.colorMuted,
    fontSize: "8.5px",
    fontWeight: 600,
    letterSpacing: "0.03em",
    textTransform: "uppercase",
  },
  // --- confusion matrix ---
  matrix: {
    borderCollapse: "separate",
    borderSpacing: "2px",
    fontSize: "9px",
  },
  matrixAxis: {
    opacity: INK,
    padding: "1px 4px",
    color: tokens.colorMuted,
    fontWeight: 600,
    textAlign: "right",
    whiteSpace: "nowrap",
    maxWidth: "72px",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  matrixCorner: {
    color: tokens.colorSubtle,
    fontSize: "8.5px",
    fontWeight: 400,
  },
  matrixCell: {
    minWidth: "24px",
    padding: "2px 4px",
    borderRadius: "3px",
    fontFamily: MONO,
    textAlign: "center",
    color: `color-mix(in srgb, ${tokens.colorText} calc(${INK} * 100%), transparent)`,
  },
  matrixDiagonal: {
    fontWeight: 700,
    color: `color-mix(in srgb, ${tokens.colorTextEmphasis} calc(${INK} * 100%), transparent)`,
  },
  // A cell's share of its gold row, in four steps: green on the diagonal,
  // red off it, and an empty cell left on the plain well.
  heatEmpty: { backgroundColor: tokens.colorSurfaceRaised },
  hit1: {
    backgroundColor: `color-mix(in srgb, ${tokens.colorSuccess} 10%, transparent)`,
  },
  hit2: {
    backgroundColor: `color-mix(in srgb, ${tokens.colorSuccess} 20%, transparent)`,
  },
  hit3: {
    backgroundColor: `color-mix(in srgb, ${tokens.colorSuccess} 32%, transparent)`,
  },
  hit4: {
    backgroundColor: `color-mix(in srgb, ${tokens.colorSuccess} 46%, transparent)`,
  },
  miss1: {
    backgroundColor: `color-mix(in srgb, ${tokens.colorDanger} 10%, transparent)`,
  },
  miss2: {
    backgroundColor: `color-mix(in srgb, ${tokens.colorDanger} 20%, transparent)`,
  },
  miss3: {
    backgroundColor: `color-mix(in srgb, ${tokens.colorDanger} 32%, transparent)`,
  },
  miss4: {
    backgroundColor: `color-mix(in srgb, ${tokens.colorDanger} 46%, transparent)`,
  },
  // --- win / tie / loss ---
  wtlRow: {
    opacity: INK,
    display: "flex",
    alignItems: "center",
    gap: "8px",
    minWidth: 0,
  },
  wtlLabel: {
    flex: "1 1 auto",
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  wtlCounts: {
    flexShrink: 0,
    fontFamily: MONO,
    fontSize: "9.5px",
  },
  wtlBar: {
    display: "flex",
    flex: "0 0 72px",
    height: "4px",
    overflow: "hidden",
    borderRadius: "2px",
    backgroundColor: tokens.colorSurfaceSunken,
  },
  wtlWin: { backgroundColor: tokens.colorSuccess },
  wtlTie: { backgroundColor: tokens.colorBorderStrong },
  wtlLoss: { backgroundColor: tokens.colorDanger },
  pairedList: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  pairedRow: {
    opacity: INK,
    display: "flex",
    alignItems: "baseline",
    gap: "6px",
    minWidth: 0,
  },
  pairedValues: {
    flexShrink: 0,
    color: tokens.colorMuted,
    fontFamily: MONO,
    fontSize: "9px",
  },
  pairedColumns: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))",
    gap: "8px",
  },
});

// --- Shared parts ------------------------------------------------------------

const DELTA_STYLE: Record<DeltaSentiment, stylex.StyleXStyles> = {
  positive: s.deltaPositive,
  negative: s.deltaNegative,
  neutral: s.deltaNeutral,
};

const HIT_STEPS = [s.hit1, s.hit2, s.hit3, s.hit4] as const;
const MISS_STEPS = [s.miss1, s.miss2, s.miss3, s.miss4] as const;

/** The tint of a confusion-matrix cell from its share of the gold row. */
function heatStyle(value: number, rowTotal: number, diagonal: boolean) {
  if (value <= 0 || rowTotal <= 0) return s.heatEmpty;
  const step = Math.min(3, Math.floor((value / rowTotal) * 4));
  return (diagonal ? HIT_STEPS : MISS_STEPS)[step];
}

function DeltaChip({
  delta,
  unit,
  direction,
}: {
  delta: number;
  unit: MetricUnit;
  direction: MetricDirection;
}) {
  const sentiment = deltaSentiment(delta, direction);
  return (
    <span
      data-eval-delta={sentiment}
      {...stylex.props(s.delta, DELTA_STYLE[sentiment])}
    >
      {formatMetricDelta(delta, unit)}
    </span>
  );
}

/** One share of the win / tie / loss bar; its size is data, so it is inline. */
function WtlSegment({
  grow,
  xstyle,
}: {
  grow: number;
  xstyle: stylex.StyleXStyles;
}) {
  const props = stylex.props(xstyle);
  return <span {...props} style={{ ...props.style, flexGrow: grow }} />;
}

function MetricChip({ label, value }: { label: string; value: string }) {
  return (
    <div {...stylex.props(s.chip)}>
      <span title={label} {...stylex.props(s.chipLabel)}>
        {label}
      </span>
      <span {...stylex.props(s.chipValue)}>{value}</span>
    </div>
  );
}

function PassPill({ passed }: { passed: boolean }) {
  return (
    <span
      data-eval-passed={passed ? "true" : "false"}
      {...stylex.props(s.pill, passed ? s.pillPass : s.pillFail)}
    >
      {passed ? "Pass" : "Fail"}
    </span>
  );
}

function Section({
  title,
  meta,
  children,
}: {
  title: string;
  meta?: string;
  children: React.ReactNode;
}) {
  return (
    <section {...stylex.props(s.section)}>
      <div {...stylex.props(s.sectionHead)}>
        <span {...stylex.props(s.sectionTitle)}>{title}</span>
        {meta ? <span {...stylex.props(s.sectionMeta)}>{meta}</span> : null}
      </div>
      {children}
    </section>
  );
}

function itemName(item: { item_label: string | null; item_key: string }) {
  return item.item_label || item.item_key;
}

// --- eval.item_result --------------------------------------------------------

export function EvalItemResultView({ data }: { data: EvalItemResult }) {
  // The parser guarantees the primary metric is among the metrics.
  const primary = data.metrics[data.primary_metric]!;
  const others = Object.entries(data.metrics).filter(
    ([key]) => key !== data.primary_metric,
  );
  return (
    <div data-eval-view="result" {...stylex.props(s.root)}>
      <div {...stylex.props(s.kpiRow)}>
        <div {...stylex.props(s.kpi)}>
          <span {...stylex.props(s.kpiLabel)}>
            {humanMetricName(data.primary_metric, primary.title)}
          </span>
          <span {...stylex.props(s.kpiValue)}>
            {formatMetricValue(primary.value, primary.unit)}
          </span>
        </div>
        {data.passed !== null ? <PassPill passed={data.passed} /> : null}
      </div>
      {others.length ? (
        <div {...stylex.props(s.chips)}>
          {others.map(([key, metric]) => (
            <MetricChip
              key={key}
              label={humanMetricName(key, metric.title)}
              value={formatMetricValue(metric.value, metric.unit)}
            />
          ))}
        </div>
      ) : null}
      {data.error_summary ? (
        <p {...stylex.props(s.callout)}>{data.error_summary}</p>
      ) : null}
      <div {...stylex.props(s.caption)}>
        <span title={data.item_key} {...stylex.props(s.captionItem)}>
          {itemName(data)}
        </span>
        <span aria-hidden="true">·</span>
        <span {...stylex.props(s.captionMono)}>{data.scorer}</span>
      </div>
    </div>
  );
}

// --- eval.summary ------------------------------------------------------------

function ConfusionMatrixView({
  name,
  matrix,
}: {
  name: string;
  matrix: ConfusionMatrixSummary;
}) {
  return (
    <Section
      title={`Confusion · ${humanMetricName(name)}`}
      meta={`Accuracy ${formatMetricValue(matrix.accuracy, "ratio")} · Macro F1 ${formatMetricValue(matrix.macro_f1, "ratio")}`}
    >
      <div {...stylex.props(s.scrollX)}>
        <table data-eval-confusion={name} {...stylex.props(s.matrix)}>
          <thead>
            <tr>
              <th scope="col" {...stylex.props(s.matrixAxis, s.matrixCorner)}>
                gold ↓ / pred →
              </th>
              {matrix.labels.map((label) => (
                <th
                  key={label}
                  scope="col"
                  title={label}
                  {...stylex.props(s.matrixAxis)}
                >
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {matrix.counts.map((row, rowIndex) => {
              const rowTotal = row.reduce((sum, value) => sum + value, 0);
              const gold = matrix.labels[rowIndex];
              return (
                <tr key={gold}>
                  <th scope="row" title={gold} {...stylex.props(s.matrixAxis)}>
                    {gold}
                  </th>
                  {row.map((value, colIndex) => {
                    const diagonal = rowIndex === colIndex;
                    return (
                      <td
                        key={colIndex}
                        data-eval-diagonal={diagonal ? "true" : undefined}
                        {...stylex.props(
                          s.matrixCell,
                          diagonal && s.matrixDiagonal,
                          heatStyle(value, rowTotal, diagonal),
                        )}
                      >
                        {value}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Section>
  );
}

export function EvalSummaryView({ data }: { data: EvalSummary }) {
  const primaryMacro = data.macro_metrics[data.primary_metric] ?? null;
  const microKey =
    data.primary_metric in data.micro_metrics
      ? data.primary_metric
      : `micro_${data.primary_metric}` in data.micro_metrics
        ? `micro_${data.primary_metric}`
        : null;
  const primaryMicro = microKey ? data.micro_metrics[microKey] : null;
  const primaryUnit = primaryMacro?.unit ?? primaryMicro?.unit ?? "raw";
  const primaryName = humanMetricName(
    data.primary_metric,
    primaryMacro?.title ?? primaryMicro?.title,
  );

  const chips: { key: string; label: string; value: string }[] = [];
  for (const [key, metric] of Object.entries(data.micro_metrics)) {
    if (key === microKey) continue;
    chips.push({
      key: `micro:${key}`,
      label: `Micro ${humanMetricName(key, metric.title)}`,
      value: formatMetricValue(metric.value, metric.unit),
    });
  }
  for (const [key, stats] of Object.entries(data.macro_metrics)) {
    if (key === data.primary_metric) continue;
    chips.push({
      key: `macro:${key}`,
      label: humanMetricName(key, stats.title),
      value: formatMetricValue(stats.mean, stats.unit),
    });
  }
  const matrices = Object.entries(data.confusion_matrices);

  return (
    <div data-eval-view="summary" {...stylex.props(s.root)}>
      <span title={data.run_label} {...stylex.props(s.runLabel)}>
        {data.run_label}
      </span>
      <div {...stylex.props(s.kpiStrip)}>
        <div {...stylex.props(s.kpi)}>
          <span {...stylex.props(s.kpiLabel)}>
            {primaryMicro ? `${primaryName} · micro` : primaryName}
          </span>
          <span {...stylex.props(s.kpiValue)}>
            {primaryMicro
              ? formatMetricValue(primaryMicro.value, primaryMicro.unit)
              : primaryMacro
                ? formatMetricValue(primaryMacro.mean, primaryMacro.unit)
                : "—"}
          </span>
        </div>
        {primaryMacro ? (
          <div {...stylex.props(s.kpi)}>
            <span {...stylex.props(s.kpiLabel)}>Macro</span>
            <span {...stylex.props(s.kpiAside)}>
              {formatMetricValue(primaryMacro.mean, primaryUnit)} ±{" "}
              {formatMetricValue(primaryMacro.std, primaryUnit)}
            </span>
          </div>
        ) : null}
        <div {...stylex.props(s.kpi)}>
          <span {...stylex.props(s.kpiLabel)}>Items</span>
          <span {...stylex.props(s.kpiAside)}>
            {data.item_count} {data.item_count === 1 ? "item" : "items"}
          </span>
        </div>
        {data.pass_rate !== null ? (
          <div {...stylex.props(s.kpi)}>
            <span {...stylex.props(s.kpiLabel)}>Pass rate</span>
            <span {...stylex.props(s.kpiAside)}>
              {formatMetricValue(data.pass_rate, "ratio")}
              {data.pass_count !== null ? ` (${data.pass_count} passed)` : ""}
            </span>
          </div>
        ) : null}
      </div>
      {chips.length ? (
        <div {...stylex.props(s.chips)}>
          {chips.slice(0, MAX_CHIPS).map((chip) => (
            <MetricChip key={chip.key} label={chip.label} value={chip.value} />
          ))}
        </div>
      ) : null}
      {matrices.map(([name, matrix]) => (
        <ConfusionMatrixView key={name} name={name} matrix={matrix} />
      ))}
      {data.worst_items.length ? (
        <Section title="Worst examples" meta={`${data.worst_items.length}`}>
          <div {...stylex.props(s.scrollX)}>
            <table {...stylex.props(s.table)}>
              <thead>
                <tr>
                  <th scope="col" {...stylex.props(s.th, s.leading)}>
                    Item
                  </th>
                  <th scope="col" {...stylex.props(s.th)}>
                    {primaryName}
                  </th>
                  <th scope="col" {...stylex.props(s.th, s.leading)}>
                    Error
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.worst_items.map((item) => (
                  <tr key={item.item_key}>
                    <td
                      title={item.item_key}
                      {...stylex.props(s.td, s.leading)}
                    >
                      {itemName(item)}
                    </td>
                    <td {...stylex.props(s.td)}>
                      {formatMetricValue(item.primary_value, primaryUnit)}
                    </td>
                    <td {...stylex.props(s.td, s.wrapCell)}>
                      {item.error_summary ?? ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
      ) : null}
    </div>
  );
}

// --- eval.comparison ---------------------------------------------------------

function PairedDeltaList({
  title,
  rows,
  unit,
  direction,
}: {
  title: string;
  rows: readonly PairedItemDelta[];
  unit: MetricUnit;
  direction: MetricDirection;
}) {
  return (
    <Section title={title} meta={`${rows.length}`}>
      <ul {...stylex.props(s.pairedList)}>
        {rows.slice(0, MAX_PAIRED_ROWS).map((row) => (
          <li
            key={`${row.candidate_label}:${row.item_key}`}
            {...stylex.props(s.pairedRow)}
          >
            <span
              title={`${row.item_key} · ${row.candidate_label}`}
              {...stylex.props(s.wtlLabel)}
            >
              {itemName(row)}{" "}
              <span {...stylex.props(s.sectionMeta)}>
                {row.candidate_label}
              </span>
            </span>
            <span {...stylex.props(s.pairedValues)}>
              {formatMetricValue(row.baseline_value, unit)} →{" "}
              {formatMetricValue(row.candidate_value, unit)}
            </span>
            <DeltaChip delta={row.delta} unit={unit} direction={direction} />
          </li>
        ))}
      </ul>
    </Section>
  );
}

export function EvalComparisonView({ data }: { data: EvalComparison }) {
  const baselineIndex = Math.max(
    0,
    data.candidates.findIndex((c) => c.label === data.baseline_label),
  );
  const columns = data.metric_names.map((name) => {
    const sample = data.candidates
      .map((candidate) => candidate.metrics[name])
      .find((metric) => metric !== undefined);
    return {
      name,
      label: humanMetricName(name, sample?.title),
      unit: sample?.unit ?? ("raw" as MetricUnit),
      direction: sample?.direction ?? ("higher_is_better" as MetricDirection),
    };
  });
  const primaryUnit =
    columns.find((column) => column.name === data.primary_metric)?.unit ??
    data.candidates[baselineIndex]?.metrics[data.primary_metric]?.unit ??
    "raw";
  const showPassRate = data.candidates.some((c) => c.pass_rate !== null);
  const wtl = Object.entries(data.win_tie_loss);

  return (
    <div data-eval-view="comparison" {...stylex.props(s.root)}>
      <Section
        title="Leaderboard"
        meta={`${data.candidates.length} runs · vs ${data.baseline_label}`}
      >
        <div {...stylex.props(s.scrollX)}>
          <table {...stylex.props(s.table)}>
            <thead>
              <tr>
                <th scope="col" {...stylex.props(s.th, s.leading)}>
                  Candidate
                </th>
                <th scope="col" {...stylex.props(s.th)}>
                  Items
                </th>
                {showPassRate ? (
                  <th scope="col" {...stylex.props(s.th)}>
                    Pass rate
                  </th>
                ) : null}
                {columns.map((column) => (
                  <th
                    key={column.name}
                    scope="col"
                    title={column.name}
                    {...stylex.props(s.th)}
                  >
                    {column.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.candidates.map((candidate, index) => {
                const baseline = index === baselineIndex;
                return (
                  <tr
                    key={candidate.label}
                    data-eval-baseline={baseline ? "true" : undefined}
                  >
                    <th
                      scope="row"
                      title={candidate.label}
                      {...stylex.props(s.td, s.leading)}
                    >
                      {candidate.label}
                      {baseline ? (
                        <span {...stylex.props(s.baselineTag)}>Baseline</span>
                      ) : null}
                    </th>
                    <td {...stylex.props(s.td)}>{candidate.item_count}</td>
                    {showPassRate ? (
                      <td {...stylex.props(s.td)}>
                        {candidate.pass_rate !== null
                          ? formatMetricValue(candidate.pass_rate, "ratio")
                          : "—"}
                      </td>
                    ) : null}
                    {columns.map((column) => {
                      const metric = candidate.metrics[column.name];
                      const winner =
                        data.best_by_metric[column.name] === candidate.label;
                      const delta =
                        !baseline && column.name === data.primary_metric
                          ? candidate.deltas_vs_baseline[column.name]
                          : undefined;
                      return (
                        <td
                          key={column.name}
                          data-eval-winner={winner ? "true" : undefined}
                          {...stylex.props(s.td, winner && s.winner)}
                        >
                          {metric
                            ? formatMetricValue(metric.value, metric.unit)
                            : "—"}
                          {delta !== undefined ? (
                            <DeltaChip
                              delta={delta}
                              unit={metric?.unit ?? column.unit}
                              direction={metric?.direction ?? column.direction}
                            />
                          ) : null}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Section>
      {data.paired_item_count > 0 && wtl.length ? (
        <Section
          title="Win / Tie / Loss"
          meta={`${data.paired_item_count} paired`}
        >
          {wtl.map(([label, counts]) => (
            <div key={label} data-eval-wtl={label} {...stylex.props(s.wtlRow)}>
              <span title={label} {...stylex.props(s.wtlLabel)}>
                {label}
              </span>
              <span aria-hidden="true" {...stylex.props(s.wtlBar)}>
                <WtlSegment grow={counts.wins} xstyle={s.wtlWin} />
                <WtlSegment grow={counts.ties} xstyle={s.wtlTie} />
                <WtlSegment grow={counts.losses} xstyle={s.wtlLoss} />
              </span>
              <span {...stylex.props(s.wtlCounts)}>
                <span {...stylex.props(s.textPositive)}>{counts.wins}W</span> /{" "}
                {counts.ties}T /{" "}
                <span {...stylex.props(s.textNegative)}>{counts.losses}L</span>
              </span>
            </div>
          ))}
        </Section>
      ) : null}
      {data.top_improvements.length || data.top_regressions.length ? (
        <div {...stylex.props(s.pairedColumns)}>
          {data.top_improvements.length ? (
            <PairedDeltaList
              title="Top improvements"
              rows={data.top_improvements}
              unit={primaryUnit}
              direction={data.primary_direction}
            />
          ) : null}
          {data.top_regressions.length ? (
            <PairedDeltaList
              title="Top regressions"
              rows={data.top_regressions}
              unit={primaryUnit}
              direction={data.primary_direction}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

// --- Live card ---------------------------------------------------------------

export async function fetchEvalPayload(
  url: string,
  { signal }: { readonly signal?: AbortSignal } = {},
): Promise<unknown> {
  const response = await fetch(url, { credentials: "same-origin", signal });
  if (!response.ok) {
    throw new ApiError(response.status, "Could not load evaluation.");
  }
  return response.json();
}

/** The scorecard a parsed payload draws as, or `null` when it does not parse. */
export function evalPayloadView(
  previewKind: EvalPreviewKind,
  payload: unknown,
): React.ReactElement | null {
  switch (previewKind) {
    case "eval-result": {
      const data = parseEvalItemResult(payload);
      return data ? <EvalItemResultView data={data} /> : null;
    }
    case "eval-summary": {
      const data = parseEvalSummary(payload);
      return data ? <EvalSummaryView data={data} /> : null;
    }
    case "eval-comparison": {
      const data = parseEvalComparison(payload);
      return data ? <EvalComparisonView data={data} /> : null;
    }
  }
}

/**
 * An evaluation artifact on a canvas card: reads the payload and draws its
 * scorecard inside the plate. While the card is interactive the scorecard
 * scrolls instead of handing the press to the card's drag.
 */
export function EvalArtifactRenderer({
  workspaceId,
  artifactId,
  previewKind,
  plateHeight,
  interactive,
}: {
  workspaceId: string;
  artifactId: string;
  previewKind: EvalPreviewKind;
  plateHeight: number | string;
  interactive: boolean;
}) {
  const { data, error, isLoading } = useSWR(
    artifactInlineContentUrl(workspaceId, artifactId),
    fetchEvalPayload,
    { keepPreviousData: true, revalidateIfStale: false },
  );
  const view = React.useMemo(
    () => (data === undefined ? null : evalPayloadView(previewKind, data)),
    [data, previewKind],
  );

  if (!view) {
    if (data === undefined && (isLoading || !error)) {
      return (
        <PreviewSkeleton kind="document" loading status="Loading evaluation…" />
      );
    }
    return (
      <div role="status" {...stylex.props(s.status)}>
        Evaluation unavailable
      </div>
    );
  }
  const viewport = stylex.props(s.viewport);
  return (
    <div
      data-cell-interactive-viewport={interactive ? "true" : undefined}
      className={
        interactive
          ? `nodrag nowheel ${viewport.className ?? ""}`
          : viewport.className
      }
      onPointerDown={
        interactive ? (event) => event.stopPropagation() : undefined
      }
      style={{ ...viewport.style, height: plateHeight }}
    >
      {view}
    </div>
  );
}
