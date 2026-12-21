import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  EvalComparisonView,
  EvalItemResultView,
  EvalSummaryView,
  evalPayloadView,
} from "./eval-artifact-renderer";
import {
  deltaSentiment,
  formatMetricDelta,
  formatMetricValue,
  humanMetricName,
  parseEvalComparison,
  parseEvalItemResult,
  parseEvalSummary,
  type EvalComparison,
  type EvalItemResult,
  type EvalSummary,
} from "./eval-payload";

const ITEM_RESULT = {
  evaluator: "ocr",
  scorer: "text.cer",
  item_key: "page-12",
  item_label: "Page 12",
  primary_metric: "cer",
  metrics: {
    cer: { value: 0.042, direction: "lower_is_better", unit: "ratio" },
    wer: { value: 0.11, direction: "lower_is_better", unit: "ratio" },
    char_count: { value: 1320, direction: "neutral", unit: "count" },
  },
  aggregables: {
    cer: { kind: "ratio", numerator: 55, denominator: 1320 },
  },
  passed: false,
  error_summary: "Dropped the footnote line",
  subject_refs: {},
};

const SUMMARY = {
  run_label: "OCR run · March",
  evaluator: "ocr",
  scorer: "text.cer",
  item_count: 40,
  primary_metric: "f1",
  micro_metrics: {
    micro_f1: { value: 0.88, unit: "ratio" },
    precision: { value: 0.9, unit: "ratio" },
  },
  macro_metrics: {
    f1: {
      mean: 0.84,
      median: 0.86,
      min: 0.4,
      max: 1,
      std: 0.12,
      count: 40,
      unit: "ratio",
    },
    distance: {
      mean: 1.234,
      median: 1,
      min: 0,
      max: 4,
      std: 0.5,
      count: 40,
      direction: "lower_is_better",
      unit: "distance_km",
    },
  },
  pass_count: 30,
  pass_rate: 0.75,
  confusion_matrices: {
    label: {
      labels: ["cat", "dog"],
      counts: [
        [8, 2],
        [1, 9],
      ],
      per_class: [
        {
          label: "cat",
          support: 10,
          tp: 8,
          fp: 1,
          fn: 2,
          precision: 0.889,
          recall: 0.8,
          f1: 0.842,
        },
      ],
      accuracy: 0.85,
      macro_f1: 0.849,
      micro_f1: 0.85,
    },
  },
  worst_items: [
    {
      item_key: "page-3",
      item_label: null,
      primary_value: 0.4,
      metrics: { f1: 0.4 },
      passed: false,
      error_summary: "Merged two columns",
    },
  ],
  items: [],
};

const COMPARISON = {
  baseline_label: "tesseract",
  primary_metric: "cer",
  primary_direction: "lower_is_better",
  metric_names: ["cer", "wer"],
  candidates: [
    {
      label: "tesseract",
      evaluator: "ocr",
      scorer: "text.cer",
      item_count: 40,
      primary_metric: "cer",
      metrics: {
        cer: { value: 0.08, direction: "lower_is_better", unit: "ratio" },
        wer: { value: 0.2, direction: "lower_is_better", unit: "ratio" },
      },
      deltas_vs_baseline: {},
      pass_rate: 0.5,
    },
    {
      label: "mistral-ocr",
      evaluator: "ocr",
      scorer: "text.cer",
      item_count: 40,
      primary_metric: "cer",
      metrics: {
        cer: { value: 0.038, direction: "lower_is_better", unit: "ratio" },
        wer: { value: 0.21, direction: "lower_is_better", unit: "ratio" },
      },
      deltas_vs_baseline: { cer: -0.042, wer: 0.01 },
      pass_rate: 0.8,
    },
  ],
  best_by_metric: { cer: "mistral-ocr", wer: "tesseract" },
  paired_item_count: 40,
  win_tie_loss: { "mistral-ocr": { wins: 30, ties: 4, losses: 6 } },
  top_improvements: [
    {
      item_key: "page-7",
      item_label: "Page 7",
      baseline_value: 0.3,
      candidate_label: "mistral-ocr",
      candidate_value: 0.05,
      delta: -0.25,
      improved: true,
    },
  ],
  top_regressions: [
    {
      item_key: "page-9",
      item_label: null,
      baseline_value: 0.02,
      candidate_label: "mistral-ocr",
      candidate_value: 0.1,
      delta: 0.08,
      improved: false,
    },
  ],
};

function parsed<T>(value: T | null): T {
  expect(value).not.toBeNull();
  return value as T;
}

describe("eval payload parsers", () => {
  it("reads an item result and fills its defaults", () => {
    const result = parsed(parseEvalItemResult(ITEM_RESULT));
    expect(result.primary_metric).toBe("cer");
    expect(result.metrics.cer?.direction).toBe("lower_is_better");
    expect(result.passed).toBe(false);

    const minimal = parsed(
      parseEvalItemResult({
        evaluator: "e",
        scorer: "s",
        item_key: "k",
        primary_metric: "m",
        metrics: { m: { value: 1 } },
      }),
    );
    expect(minimal.metrics.m).toEqual({
      value: 1,
      direction: "higher_is_better",
      unit: "raw",
      title: null,
    });
    expect(minimal.item_label).toBeNull();
    expect(minimal.passed).toBeNull();
  });

  it("rejects malformed item results without throwing", () => {
    expect(parseEvalItemResult(null)).toBeNull();
    expect(parseEvalItemResult("text")).toBeNull();
    expect(parseEvalItemResult([])).toBeNull();
    expect(
      parseEvalItemResult({ ...ITEM_RESULT, primary_metric: "missing" }),
    ).toBeNull();
    expect(
      parseEvalItemResult({
        ...ITEM_RESULT,
        metrics: { cer: { value: "0.1" } },
      }),
    ).toBeNull();
    expect(
      parseEvalItemResult({
        ...ITEM_RESULT,
        metrics: { cer: { value: 0.1, unit: "furlongs" } },
      }),
    ).toBeNull();
    expect(parseEvalItemResult({ ...ITEM_RESULT, scorer: "" })).toBeNull();
  });

  it("reads a summary with a confusion matrix and worst items", () => {
    const summary = parsed(parseEvalSummary(SUMMARY));
    expect(summary.item_count).toBe(40);
    expect(summary.macro_metrics.f1?.mean).toBe(0.84);
    expect(summary.confusion_matrices.label?.labels).toEqual(["cat", "dog"]);
    expect(summary.worst_items[0]?.item_key).toBe("page-3");
    expect(summary.pass_rate).toBe(0.75);
  });

  it("rejects malformed summaries", () => {
    expect(parseEvalSummary({})).toBeNull();
    expect(parseEvalSummary({ ...SUMMARY, macro_metrics: "f1" })).toBeNull();
    expect(
      parseEvalSummary({
        ...SUMMARY,
        confusion_matrices: {
          label: {
            ...SUMMARY.confusion_matrices.label,
            counts: [[8, 2], [1]],
          },
        },
      }),
    ).toBeNull();
    expect(
      parseEvalSummary({ ...SUMMARY, worst_items: [{ item_key: "x" }] }),
    ).toBeNull();
  });

  it("reads a comparison and rejects a malformed one", () => {
    const comparison = parsed(parseEvalComparison(COMPARISON));
    expect(comparison.candidates).toHaveLength(2);
    expect(comparison.win_tie_loss["mistral-ocr"]?.wins).toBe(30);
    expect(comparison.top_improvements[0]?.improved).toBe(true);

    expect(parseEvalComparison({ ...COMPARISON, candidates: [] })).toBeNull();
    expect(
      parseEvalComparison({ ...COMPARISON, primary_direction: undefined }),
    ).toBeNull();
    expect(
      parseEvalComparison({
        ...COMPARISON,
        win_tie_loss: { x: { wins: -1, ties: 0, losses: 0 } },
      }),
    ).toBeNull();
    expect(parseEvalComparison(42)).toBeNull();
  });
});

describe("eval formatting", () => {
  it("formats each unit", () => {
    expect(formatMetricValue(0.8771, "ratio")).toBe("87.7%");
    expect(formatMetricValue(42.25, "percent")).toBe("42.3%");
    expect(formatMetricValue(12, "count")).toBe("12");
    expect(formatMetricValue(12.34, "count")).toBe("12.3");
    expect(formatMetricValue(1.2345, "distance_km")).toBe("1.23 km");
    expect(formatMetricValue(3.5, "seconds")).toBe("3.50s");
    expect(formatMetricValue(7, "raw")).toBe("7");
    expect(formatMetricValue(0.12345, "raw")).toBe("0.123");
  });

  it.each([
    [0, "ratio", "0.0%", "neutral"],
    [-0.0004, "ratio", "-0.04%", "negative"],
    [-0.00001, "ratio", "-0.001%", "negative"],
    [0.04, "percent", "+0.04%", "positive"],
    [-0.0004, "seconds", "-0.0004s", "negative"],
    [1e-12, "ratio", "0.0%", "neutral"],
  ] as const)(
    "keeps %s %s consistent with its sentiment",
    (delta, unit, expected, direction) => {
      const text = formatMetricDelta(delta, unit);
      const sentiment = deltaSentiment(delta, "higher_is_better");

      expect(text).toBe(expected);
      expect(sentiment).toBe(direction);
    },
  );

  it.each([
    [0.9996, "ratio"],
    [99.96, "percent"],
  ] as const)("keeps %s %s below certainty", (value, unit) => {
    const text = formatMetricValue(value, unit);

    expect(text).toBe("99.96%");
  });

  it("signs deltas", () => {
    expect(formatMetricDelta(0.042, "ratio")).toBe("+4.2%");
    expect(formatMetricDelta(-0.35, "distance_km")).toBe("-0.35 km");
    expect(formatMetricDelta(-3, "count")).toBe("-3");
  });

  it("reads a delta in its metric's direction", () => {
    expect(deltaSentiment(0.1, "higher_is_better")).toBe("positive");
    expect(deltaSentiment(-0.1, "higher_is_better")).toBe("negative");
    // CER: a drop is an improvement.
    expect(deltaSentiment(-0.042, "lower_is_better")).toBe("positive");
    expect(deltaSentiment(0.042, "lower_is_better")).toBe("negative");
    expect(deltaSentiment(5, "neutral")).toBe("neutral");
    expect(deltaSentiment(1e-12, "higher_is_better")).toBe("neutral");
  });

  it("names metrics for a person", () => {
    expect(humanMetricName("macro_f1")).toBe("Macro F1");
    expect(humanMetricName("cer")).toBe("CER");
    expect(humanMetricName("mean_iou")).toBe("Mean IoU");
    expect(humanMetricName("distance_km")).toBe("Distance km");
    expect(humanMetricName("wer", "Word error")).toBe("Word error");
    expect(humanMetricName("wer", "  ")).toBe("WER");
  });
});

describe("eval scorecards", () => {
  it("draws an item result with its KPI, chips, verdict and error", () => {
    const html = renderToStaticMarkup(
      <EvalItemResultView
        data={parsed(parseEvalItemResult(ITEM_RESULT)) as EvalItemResult}
      />,
    );
    expect(html).toContain('data-eval-view="result"');
    expect(html).toContain("CER");
    expect(html).toContain("4.2%");
    expect(html).toContain('data-eval-passed="false"');
    expect(html).toContain("Fail");
    expect(html).toContain("WER");
    expect(html).toContain("11.0%");
    expect(html).toContain("Char count");
    expect(html).toContain("1320");
    expect(html).toContain("Dropped the footnote line");
    expect(html).toContain("Page 12");
    expect(html).toContain("text.cer");
  });

  it("omits the verdict when an item was not judged", () => {
    const html = renderToStaticMarkup(
      <EvalItemResultView
        data={parsed(parseEvalItemResult({ ...ITEM_RESULT, passed: null }))}
      />,
    );
    expect(html).not.toContain("data-eval-passed");
  });

  it("draws a summary with its headline, matrix and worst examples", () => {
    const html = renderToStaticMarkup(
      <EvalSummaryView
        data={parsed(parseEvalSummary(SUMMARY)) as EvalSummary}
      />,
    );
    expect(html).toContain("OCR run · March");
    // Micro headline, macro mean ± std.
    expect(html).toContain("88.0%");
    expect(html).toContain("84.0% ± 12.0%");
    expect(html).toContain("40 items");
    expect(html).toContain("75.0% (30 passed)");
    expect(html).toContain("Micro Precision");
    expect(html).toContain("1.23 km");
    // Confusion matrix.
    expect(html).toContain('data-eval-confusion="label"');
    expect(html).toContain("Accuracy 85.0%");
    expect(html).toContain("Macro F1 84.9%");
    expect(html.match(/data-eval-diagonal="true"/g)).toHaveLength(2);
    // Worst examples.
    expect(html).toContain("Worst examples");
    expect(html).toContain("page-3");
    expect(html).toContain("Merged two columns");
  });

  it("keeps an unrelated pooled F1 out of the primary metric", () => {
    const data = parsed(
      parseEvalSummary({ ...SUMMARY, primary_metric: "distance" }),
    );
    const html = renderToStaticMarkup(<EvalSummaryView data={data} />);
    expect(html).not.toContain("Distance · micro");
    expect(html).toContain("1.23 km");
  });

  it("leaves out a matrix and worst list the summary does not carry", () => {
    const html = renderToStaticMarkup(
      <EvalSummaryView
        data={parsed(
          parseEvalSummary({
            ...SUMMARY,
            confusion_matrices: {},
            worst_items: [],
          }),
        )}
      />,
    );
    expect(html).not.toContain("data-eval-confusion");
    expect(html).not.toContain("Worst examples");
  });

  it("draws a comparison leaderboard with winners, deltas and paired items", () => {
    const html = renderToStaticMarkup(
      <EvalComparisonView
        data={parsed(parseEvalComparison(COMPARISON)) as EvalComparison}
      />,
    );
    expect(html).toContain("Leaderboard");
    expect(html).toContain("Baseline");
    expect(html).toContain('data-eval-baseline="true"');
    expect(html).toContain("Pass rate");
    expect(html).toContain("80.0%");
    // One winner per metric.
    expect(html.match(/data-eval-winner="true"/g)).toHaveLength(2);
    // The candidate's CER fell: a negative delta that reads as good news.
    expect(html).toContain('data-eval-delta="positive"');
    expect(html).toContain("-4.2%");
    // Win / tie / loss.
    expect(html).toContain('data-eval-wtl="mistral-ocr"');
    expect(html).toContain("30W");
    expect(html).toContain("4T");
    expect(html).toContain("6L");
    // Paired lists.
    expect(html).toContain("Top improvements");
    expect(html).toContain("Page 7");
    expect(html).toContain("30.0% → 5.0%");
    expect(html).toContain("-25.0%");
    expect(html).toContain("Top regressions");
    expect(html).toContain("page-9");
    expect(html).toContain("+8.0%");
    expect(html).toContain('data-eval-delta="negative"');
  });

  it("chooses a view by preview kind and refuses a payload of the wrong kind", () => {
    expect(evalPayloadView("eval-result", ITEM_RESULT)).not.toBeNull();
    expect(evalPayloadView("eval-summary", SUMMARY)).not.toBeNull();
    expect(evalPayloadView("eval-comparison", COMPARISON)).not.toBeNull();
    expect(evalPayloadView("eval-summary", ITEM_RESULT)).toBeNull();
    expect(evalPayloadView("eval-result", "not json")).toBeNull();
  });
});
