"""Compute scores, aggregate evaluation results, and compare runs."""

import re
from collections import defaultdict
from collections.abc import Sequence
from statistics import mean, median, pstdev

from grafy_core.contracts.metrics import (
    ClassMetrics,
    ConfusionMatrixAggregable,
    ConfusionMatrixSummary,
    CounterAggregable,
    EvalAggregable,
    EvalCandidateSummary,
    EvalComparison,
    EvalItemResult,
    EvalSummary,
    EvalSummaryItem,
    MacroMetricStats,
    MetricDirection,
    MetricValue,
    PairedItemDelta,
    PrCountsAggregable,
    RatioAggregable,
    WinTieLoss,
)
from grafy_core.nodes import UserFacingNodeError
from grafy_core.contracts.table import Table, TableColumn, TableValue, TableValueType


def levenshtein_distance(a: Sequence[object], b: Sequence[object]) -> int:
    if len(a) < len(b):
        a, b = b, a
    previous = list(range(len(b) + 1))
    current = previous.copy()
    for i, left in enumerate(a, start=1):
        current[0] = i
        for j, right in enumerate(b, start=1):
            current[j] = min(
                previous[j] + 1,
                current[j - 1] + 1,
                previous[j - 1] + (left != right),
            )
        previous, current = current, previous
    return previous[-1]


def normalize_text(
    text: str,
    *,
    case_sensitive: bool,
    strip_whitespace: bool,
    collapse_whitespace: bool,
) -> str:
    if not case_sensitive:
        text = text.casefold()
    if strip_whitespace:
        text = text.strip()
    if collapse_whitespace:
        text = re.sub(r"\s+", " ", text)
    return text


def compute_pr_metrics(tp: int, fp: int, fn: int) -> tuple[float, float, float]:
    if tp == fp == fn == 0:
        return 1.0, 1.0, 1.0
    precision = tp / (tp + fp) if tp + fp else 0.0
    recall = tp / (tp + fn) if tp + fn else 0.0
    f1 = (2 * tp) / (2 * tp + fp + fn)
    return precision, recall, f1


def summarize_confusion_matrix(
    labels: list[str], counts: list[list[int]]
) -> ConfusionMatrixSummary:
    matrix = ConfusionMatrixAggregable(labels=labels, counts=counts)
    predicted_totals = [sum(column) for column in zip(*matrix.counts, strict=True)]
    per_class: list[ClassMetrics] = []
    for index, (label, row) in enumerate(
        zip(matrix.labels, matrix.counts, strict=True)
    ):
        support = sum(row)
        tp = row[index]
        fp = predicted_totals[index] - tp
        fn = support - tp
        precision, recall, f1 = compute_pr_metrics(tp, fp, fn)
        per_class.append(
            ClassMetrics(
                label=label,
                support=support,
                tp=tp,
                fp=fp,
                fn=fn,
                precision=precision,
                recall=recall,
                f1=f1,
            )
        )
    correct = sum(metric.tp for metric in per_class)
    total = sum(metric.support for metric in per_class)
    _, _, micro_f1 = compute_pr_metrics(
        correct,
        sum(metric.fp for metric in per_class),
        sum(metric.fn for metric in per_class),
    )
    return ConfusionMatrixSummary(
        labels=matrix.labels,
        counts=matrix.counts,
        per_class=per_class,
        accuracy=correct / total if total else 0.0,
        macro_f1=mean(metric.f1 for metric in per_class) if per_class else 0.0,
        micro_f1=micro_f1 if total else 0.0,
    )


def _merge_confusion_matrices(
    matrices: Sequence[ConfusionMatrixAggregable],
) -> ConfusionMatrixSummary:
    labels = sorted({label for matrix in matrices for label in matrix.labels})
    positions = {label: index for index, label in enumerate(labels)}
    counts = [[0] * len(labels) for _ in labels]
    for matrix in matrices:
        indices = [positions[label] for label in matrix.labels]
        for row_index, row in zip(indices, matrix.counts, strict=True):
            for column_index, count in zip(indices, row, strict=True):
                counts[row_index][column_index] += count
    return summarize_confusion_matrix(labels, counts)


def _micro_metrics(
    aggregables: dict[str, list[EvalAggregable]],
) -> tuple[dict[str, MetricValue], dict[str, ConfusionMatrixSummary]]:
    metrics: dict[str, MetricValue] = {}
    matrices: dict[str, ConfusionMatrixSummary] = {}
    for key, values in aggregables.items():
        first = values[0]
        if any(value.kind != first.kind for value in values):
            raise UserFacingNodeError(
                "An aggregable has different kinds across evaluation results."
            )
        if isinstance(first, PrCountsAggregable):
            pr_counts = [
                value for value in values if isinstance(value, PrCountsAggregable)
            ]
            scores = compute_pr_metrics(
                sum(value.tp for value in pr_counts),
                sum(value.fp for value in pr_counts),
                sum(value.fn for value in pr_counts),
            )
            if key == "positive" and not any(
                value.tp + value.fp + value.fn for value in pr_counts
            ):
                scores = (0.0, 0.0, 0.0)
            prefix = "micro" if key == "pr" else key
            for name, score in zip(("precision", "recall", "f1"), scores, strict=True):
                metrics[f"{prefix}_{name}"] = MetricValue(value=score, unit="ratio")
        elif isinstance(first, RatioAggregable):
            ratios = [value for value in values if isinstance(value, RatioAggregable)]
            numerator = sum(value.numerator for value in ratios)
            denominator = sum(value.denominator for value in ratios)
            if not denominator:
                continue
            metrics[key] = MetricValue(
                value=numerator / denominator,
                direction=first.direction,
                unit=first.unit,
                title=first.title,
            )
        elif isinstance(first, CounterAggregable):
            metrics[key] = MetricValue(
                value=sum(
                    value.value
                    for value in values
                    if isinstance(value, CounterAggregable)
                ),
                direction=first.direction,
                unit=first.unit,
                title=first.title,
            )
        else:
            matrix = _merge_confusion_matrices(
                [
                    value
                    for value in values
                    if isinstance(value, ConfusionMatrixAggregable)
                ]
            )
            matrices[key] = matrix
            metrics[f"{key}_accuracy"] = MetricValue(
                value=matrix.accuracy, unit="ratio"
            )
            metrics[f"{key}_macro_f1"] = MetricValue(
                value=matrix.macro_f1, unit="ratio"
            )
    return metrics, matrices


def _macro_stats(scores: Sequence[MetricValue]) -> MacroMetricStats:
    values = [score.value for score in scores]
    first = scores[0]
    return MacroMetricStats(
        mean=mean(values),
        median=median(values),
        min=min(values),
        max=max(values),
        std=pstdev(values),
        count=len(values),
        direction=first.direction,
        unit=first.unit,
        title=first.title,
    )


def _table(
    columns: Sequence[tuple[str, str, TableValueType]],
    rows: list[dict[str, TableValue]],
) -> Table:
    return Table(
        columns=[
            TableColumn(id=key, title=title, value_type=value_type)
            for key, title, value_type in columns
        ],
        rows=rows,
    )


def aggregate_eval_results(
    results: Sequence[EvalItemResult], *, run_label: str, worst_k: int
) -> tuple[EvalSummary, Table]:
    if not results:
        raise UserFacingNodeError("Provide at least one evaluation result.")
    first = results[0]
    scores: dict[str, list[MetricValue]] = defaultdict(list)
    aggregables: dict[str, list[EvalAggregable]] = defaultdict(list)
    items: list[EvalSummaryItem] = []
    pass_flags: list[bool] = []
    for result in results:
        if result.primary_metric != first.primary_metric:
            raise UserFacingNodeError(
                "Evaluation results must share the same primary_metric."
            )
        for key, metric in result.metrics.items():
            scores[key].append(metric)
        for key, value in result.aggregables.items():
            aggregables[key].append(value)
        if result.passed is not None:
            pass_flags.append(result.passed)
        items.append(
            EvalSummaryItem(
                item_key=result.item_key,
                item_label=result.item_label,
                primary_value=result.metrics[first.primary_metric].value,
                metrics={key: metric.value for key, metric in result.metrics.items()},
                passed=result.passed,
                error_summary=result.error_summary,
                subject_refs=result.subject_refs,
            )
        )
    direction = first.metrics[first.primary_metric].direction
    worst = items
    if direction != "neutral":
        worst = sorted(
            items,
            key=lambda item: item.primary_value,
            reverse=direction == "lower_is_better",
        )
    micro_metrics, matrices = _micro_metrics(aggregables)
    summary = EvalSummary(
        run_label=run_label
        if run_label.strip()
        else f"{first.evaluator} · {first.scorer}",
        evaluator=first.evaluator,
        scorer=first.scorer,
        item_count=len(items),
        primary_metric=first.primary_metric,
        micro_metrics=micro_metrics,
        macro_metrics={key: _macro_stats(values) for key, values in scores.items()},
        pass_count=sum(pass_flags) if pass_flags else None,
        pass_rate=sum(pass_flags) / len(pass_flags) if pass_flags else None,
        confusion_matrices=matrices,
        worst_items=worst[:worst_k],
        items=items,
    )
    table = _table(
        [
            ("item_key", "Item key", TableValueType.TEXT),
            ("item_label", "Item label", TableValueType.TEXT),
            ("primary_value", "Primary value", TableValueType.NUMBER),
            ("passed", "Passed", TableValueType.BOOLEAN),
            ("error_summary", "Error summary", TableValueType.TEXT),
        ],
        [
            {
                "item_key": item.item_key,
                "item_label": item.item_label,
                "primary_value": item.primary_value,
                "passed": item.passed,
                "error_summary": item.error_summary,
            }
            for item in items
        ],
    )
    return summary, table


def _headline_metrics(summary: EvalSummary) -> dict[str, MetricValue]:
    metrics = {
        key: MetricValue(
            value=stat.mean, direction=stat.direction, unit=stat.unit, title=stat.title
        )
        for key, stat in summary.macro_metrics.items()
        if key not in summary.micro_metrics
    }
    metrics.update(summary.micro_metrics)
    pooled_primary = summary.micro_metrics.get(f"micro_{summary.primary_metric}")
    if (
        pooled_primary is not None
        and summary.primary_metric not in summary.micro_metrics
    ):
        metrics[summary.primary_metric] = pooled_primary
    return metrics


def _best_by_metric(
    candidates: Sequence[EvalCandidateSummary], metric_names: Sequence[str]
) -> dict[str, str]:
    best: dict[str, str] = {}
    for key in metric_names:
        scores = [
            (candidate.label, candidate.metrics[key])
            for candidate in candidates
            if key in candidate.metrics
        ]
        direction = scores[0][1].direction
        if direction == "neutral":
            continue
        choose = max if direction == "higher_is_better" else min
        best[key] = choose(scores, key=lambda score: score[1].value)[0]
    return best


def _improvement(delta: float, direction: MetricDirection) -> float:
    if direction == "neutral":
        return 0.0
    return delta if direction == "higher_is_better" else -delta


def _paired_deltas(
    baseline: dict[str, EvalSummaryItem],
    items: Sequence[EvalSummaryItem],
    label: str,
    direction: MetricDirection,
) -> list[PairedItemDelta]:
    deltas: list[PairedItemDelta] = []
    for item in items:
        key = item.item_key
        previous = baseline.get(key)
        if previous is None:
            continue
        delta = item.primary_value - previous.primary_value
        deltas.append(
            PairedItemDelta(
                item_key=key,
                item_label=item.item_label or previous.item_label,
                baseline_value=previous.primary_value,
                candidate_label=label,
                candidate_value=item.primary_value,
                delta=delta,
                improved=_improvement(delta, direction) > 1e-9,
            )
        )
    return deltas


def compare_eval_summaries(
    summaries: Sequence[EvalSummary], *, top_k_deltas: int
) -> tuple[EvalComparison, Table, Table]:
    if not summaries:
        raise UserFacingNodeError("Provide at least one evaluation summary.")
    baseline = summaries[0]
    primary_metric = baseline.primary_metric
    baseline_scores = _headline_metrics(baseline)
    if primary_metric not in baseline_scores:
        raise UserFacingNodeError(
            "The baseline primary_metric must be present in its metrics."
        )
    direction = baseline_scores[primary_metric].direction
    baseline_items = {item.item_key: item for item in baseline.items}
    used_labels: set[str] = set()
    candidates: list[EvalCandidateSummary] = []
    paired: list[PairedItemDelta] = []
    win_tie_loss: dict[str, WinTieLoss] = {}
    for index, summary in enumerate(summaries):
        if len({item.item_key for item in summary.items}) != len(summary.items):
            raise UserFacingNodeError(
                f"Run {summary.run_label!r} contains duplicate item keys. "
                "Give each item a unique key before comparing runs."
            )
        if summary.primary_metric != primary_metric:
            raise UserFacingNodeError(
                "Evaluation summaries must share the same primary_metric."
            )
        label = summary.run_label
        suffix = 2
        while label in used_labels:
            label = f"{summary.run_label} ({suffix})"
            suffix += 1
        used_labels.add(label)
        scores = baseline_scores if index == 0 else _headline_metrics(summary)
        if primary_metric not in scores:
            raise UserFacingNodeError(
                "Each summary's primary_metric must be present in its metrics."
            )
        candidates.append(
            EvalCandidateSummary(
                label=label,
                evaluator=summary.evaluator,
                scorer=summary.scorer,
                item_count=summary.item_count,
                primary_metric=primary_metric,
                metrics=scores,
                deltas_vs_baseline={
                    key: metric.value - baseline_scores[key].value
                    for key, metric in scores.items()
                    if key in baseline_scores
                }
                if index
                else {},
                pass_rate=summary.pass_rate,
            )
        )
        if index:
            deltas = _paired_deltas(baseline_items, summary.items, label, direction)
            wins = sum(delta.improved for delta in deltas)
            losses = sum(
                _improvement(delta.delta, direction) < -1e-9 for delta in deltas
            )
            win_tie_loss[label] = WinTieLoss(
                wins=wins, ties=len(deltas) - wins - losses, losses=losses
            )
            paired.extend(deltas)

    metric_names = list(
        dict.fromkeys(
            [
                primary_metric,
                *(key for candidate in candidates for key in candidate.metrics),
            ]
        )
    )
    ordered = sorted(paired, key=lambda item: _improvement(item.delta, direction))
    comparison = EvalComparison(
        baseline_label=baseline.run_label,
        primary_metric=primary_metric,
        primary_direction=direction,
        metric_names=metric_names,
        candidates=candidates,
        best_by_metric=_best_by_metric(candidates, metric_names),
        paired_item_count=len({delta.item_key for delta in paired}),
        win_tie_loss=win_tie_loss,
        top_improvements=[item for item in reversed(ordered) if item.improved][
            :top_k_deltas
        ],
        top_regressions=[
            item for item in ordered if _improvement(item.delta, direction) < -1e-9
        ][:top_k_deltas],
    )
    return comparison, _leaderboard(candidates, metric_names), _item_deltas(paired)


def _leaderboard(
    candidates: Sequence[EvalCandidateSummary], metric_names: Sequence[str]
) -> Table:
    columns = [
        ("label", "Run label", TableValueType.TEXT),
        ("evaluator", "Evaluator", TableValueType.TEXT),
        ("scorer", "Scorer", TableValueType.TEXT),
        ("item_count", "Items", TableValueType.INTEGER),
        ("pass_rate", "Pass rate", TableValueType.NUMBER),
        ("metrics", "Metrics", TableValueType.JSON),
        ("deltas_vs_baseline", "Deltas vs baseline", TableValueType.JSON),
    ]
    rows: list[dict[str, TableValue]] = []
    for candidate in candidates:
        metrics: dict[str, TableValue] = {
            key: candidate.metrics[key].value
            for key in metric_names
            if key in candidate.metrics
        }
        rows.append(
            {
                "label": candidate.label,
                "evaluator": candidate.evaluator,
                "scorer": candidate.scorer,
                "item_count": candidate.item_count,
                "pass_rate": candidate.pass_rate,
                "metrics": metrics,
                "deltas_vs_baseline": dict[str, TableValue](
                    candidate.deltas_vs_baseline
                ),
            }
        )
    return _table(columns, rows)


def _item_deltas(deltas: Sequence[PairedItemDelta]) -> Table:
    return _table(
        [
            ("item_key", "Item key", TableValueType.TEXT),
            ("item_label", "Item label", TableValueType.TEXT),
            ("baseline_value", "Baseline value", TableValueType.NUMBER),
            ("candidate_label", "Candidate label", TableValueType.TEXT),
            ("candidate_value", "Candidate value", TableValueType.NUMBER),
            ("delta", "Delta", TableValueType.NUMBER),
            ("improved", "Improved", TableValueType.BOOLEAN),
        ],
        [
            {
                "item_key": item.item_key,
                "item_label": item.item_label,
                "baseline_value": item.baseline_value,
                "candidate_label": item.candidate_label,
                "candidate_value": item.candidate_value,
                "delta": item.delta,
                "improved": item.improved,
            }
            for item in deltas
        ],
    )
