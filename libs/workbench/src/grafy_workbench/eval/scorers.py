"""Deterministic builtin evaluation scorers and their provider nodes."""

from difflib import SequenceMatcher
from typing import ClassVar, final, override

from pydantic import Field, StrictStr

from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.contracts.eval import (
    TableScoreResult,
    TableScorer,
    TextScoreResult,
    TextScorer,
    TextScorerFeature,
)
from grafy_core.contracts.eval_metrics import (
    compute_pr_metrics,
    levenshtein_distance,
)
from grafy_core.contracts.metrics import (
    ConfusionMatrixAggregable,
    CounterAggregable,
    EvalAggregable,
    MetricValue,
    PrCountsAggregable,
    RatioAggregable,
)
from grafy_core.nodes import Node, NodeExecutionContext, UserFacingNodeError
from grafy_core.contracts.table import (
    Table,
    TableColumn,
    TableColumnLookupError,
    TableValue,
    TableValueType,
    resolve_table_column,
)

from grafy_workbench.eval.declaration import EVAL
from grafy_workbench.eval.metrics import (
    normalize_text,
    summarize_confusion_matrix,
)


class ScorerInput(NodeInput):
    pass


class TextNormalizationConfig(NodeConfig):
    case_sensitive: bool = False
    strip_whitespace: bool = True
    collapse_whitespace: bool = True


def _normalize_pair(
    predicted: str, reference: str | None, config: TextNormalizationConfig
) -> tuple[str, str]:
    if reference is None:
        raise UserFacingNodeError("Connect a reference text to use this scorer.")
    args = {
        "case_sensitive": config.case_sensitive,
        "strip_whitespace": config.strip_whitespace,
        "collapse_whitespace": config.collapse_whitespace,
    }
    return normalize_text(predicted, **args), normalize_text(reference, **args)


class ExactTextScorer(TextScorer):
    scorer_name = "eval.scorer.text_exact"
    features: ClassVar[frozenset[TextScorerFeature]] = frozenset()

    def __init__(self, config: TextNormalizationConfig) -> None:
        self._config = config

    async def score(
        self, predicted: str, reference: str | None = None
    ) -> TextScoreResult:
        predicted, reference = _normalize_pair(predicted, reference, self._config)
        exact = float(predicted == reference)
        return TextScoreResult(
            scorer_name=self.scorer_name,
            primary_metric="exact_match",
            metrics={
                "exact_match": MetricValue(
                    value=exact, unit="ratio", title="Exact match"
                )
            },
            aggregables={
                "exact_match": RatioAggregable(
                    numerator=exact, denominator=1.0, title="Exact match"
                )
            },
            passed=exact == 1.0,
        )


class ExactTextScorerOutput(NodeOutput):
    scorer: ExactTextScorer


@EVAL.node(
    operator_id="eval.scorer.text_exact", version=1, title="Exact text match scorer"
)
@final
class ExactTextScorerNode(
    Node[TextNormalizationConfig, ScorerInput, ExactTextScorerOutput]
):
    """Supply a scorer that compares normalized text for equality."""

    @override
    async def run(
        self,
        _context: NodeExecutionContext,
        config: TextNormalizationConfig,
        _inputs: ScorerInput,
        /,
    ) -> ExactTextScorerOutput:
        return ExactTextScorerOutput(scorer=ExactTextScorer(config))


class CerTextScorerConfig(TextNormalizationConfig):
    case_sensitive: bool = True
    pass_cer_threshold: float | None = Field(
        default=None, ge=0.0, le=1.0, allow_inf_nan=False
    )


def _error_rate(edits: int, reference_length: int) -> float:
    return edits / reference_length if reference_length else float(edits != 0)


class CerTextScorer(TextScorer):
    scorer_name = "eval.scorer.text_cer"
    features: ClassVar[frozenset[TextScorerFeature]] = frozenset()

    def __init__(self, config: CerTextScorerConfig) -> None:
        self._config = config

    async def score(
        self, predicted: str, reference: str | None = None
    ) -> TextScoreResult:
        predicted, reference = _normalize_pair(predicted, reference, self._config)
        char_edits = levenshtein_distance(predicted, reference)
        ref_chars = len(reference)
        cer = _error_rate(char_edits, ref_chars)
        ref_words = reference.split()
        word_edits = levenshtein_distance(predicted.split(), ref_words)
        wer = _error_rate(word_edits, len(ref_words))
        exact = float(predicted == reference)
        threshold = self._config.pass_cer_threshold
        return TextScoreResult(
            scorer_name=self.scorer_name,
            primary_metric="cer",
            metrics={
                "cer": MetricValue(
                    value=cer, direction="lower_is_better", unit="ratio", title="CER"
                ),
                "wer": MetricValue(
                    value=wer, direction="lower_is_better", unit="ratio", title="WER"
                ),
                "exact_match": MetricValue(
                    value=exact, unit="ratio", title="Exact match"
                ),
                "char_edits": MetricValue(
                    value=float(char_edits),
                    direction="lower_is_better",
                    unit="count",
                    title="Character edits",
                ),
            },
            aggregables={
                "cer": RatioAggregable(
                    numerator=float(char_edits),
                    denominator=float(ref_chars),
                    direction="lower_is_better",
                    title="Micro CER",
                ),
                "wer": RatioAggregable(
                    numerator=float(word_edits),
                    denominator=float(len(ref_words)),
                    direction="lower_is_better",
                    title="Micro WER",
                ),
                "exact_match": RatioAggregable(
                    numerator=exact, denominator=1.0, title="Exact match"
                ),
                "char_edits": CounterAggregable(
                    value=float(char_edits),
                    direction="lower_is_better",
                    title="Character edits",
                ),
            },
            passed=None if threshold is None else cer <= threshold,
        )


class CerTextScorerOutput(NodeOutput):
    scorer: CerTextScorer


@EVAL.node(operator_id="eval.scorer.text_cer", version=1, title="CER / WER text scorer")
@final
class CerTextScorerNode(Node[CerTextScorerConfig, ScorerInput, CerTextScorerOutput]):
    """Supply a scorer that measures character and word error rates."""

    @override
    async def run(
        self,
        _context: NodeExecutionContext,
        config: CerTextScorerConfig,
        _inputs: ScorerInput,
        /,
    ) -> CerTextScorerOutput:
        return CerTextScorerOutput(scorer=CerTextScorer(config))


class FuzzyTextScorerConfig(TextNormalizationConfig):
    pass_threshold: float = Field(default=0.85, ge=0.0, le=1.0, allow_inf_nan=False)


class FuzzyTextScorer(TextScorer):
    scorer_name = "eval.scorer.text_fuzzy"
    features: ClassVar[frozenset[TextScorerFeature]] = frozenset()

    def __init__(self, config: FuzzyTextScorerConfig) -> None:
        self._config = config

    async def score(
        self, predicted: str, reference: str | None = None
    ) -> TextScoreResult:
        predicted, reference = _normalize_pair(predicted, reference, self._config)
        similarity = SequenceMatcher(None, predicted, reference).ratio()
        return TextScoreResult(
            scorer_name=self.scorer_name,
            primary_metric="similarity",
            metrics={
                "similarity": MetricValue(
                    value=similarity, unit="ratio", title="Similarity"
                ),
                "exact_match": MetricValue(
                    value=float(predicted == reference),
                    unit="ratio",
                    title="Exact match",
                ),
            },
            passed=similarity >= self._config.pass_threshold,
        )


class FuzzyTextScorerOutput(NodeOutput):
    scorer: FuzzyTextScorer


@EVAL.node(
    operator_id="eval.scorer.text_fuzzy",
    version=1,
    title="Fuzzy text similarity scorer",
)
@final
class FuzzyTextScorerNode(
    Node[FuzzyTextScorerConfig, ScorerInput, FuzzyTextScorerOutput]
):
    """Supply a scorer that measures fuzzy similarity between normalized texts."""

    @override
    async def run(
        self,
        _context: NodeExecutionContext,
        config: FuzzyTextScorerConfig,
        _inputs: ScorerInput,
        /,
    ) -> FuzzyTextScorerOutput:
        return FuzzyTextScorerOutput(scorer=FuzzyTextScorer(config))


class ClassificationTableScorerConfig(NodeConfig):
    key_column: StrictStr = ""
    predicted_label_column: StrictStr = Field(default="kind", min_length=1)
    reference_label_column: StrictStr = Field(default="kind", min_length=1)
    case_sensitive: bool = False
    positive_class: StrictStr = ""


def _classification_rows(
    table: Table,
    *,
    label_column: str,
    key_column: str,
    side: str,
    case_sensitive: bool,
) -> dict[str, str]:
    try:
        label_id = resolve_table_column(table.columns, label_column)
        key_id = resolve_table_column(table.columns, key_column) if key_column else None
    except TableColumnLookupError as exc:
        raise UserFacingNodeError(f"{side} table: {str(exc)[:800]}") from exc
    labels: dict[str, str] = {}
    for index, row in enumerate(table.rows):
        raw_label = row[label_id]
        if raw_label is None or raw_label == "":
            raise UserFacingNodeError(
                f"{side} table has an empty label at row {index + 1}."
            )
        raw_key = row[key_id] if key_id is not None else index
        if raw_key is None or raw_key == "":
            raise UserFacingNodeError(
                f"{side} table has an empty key at row {index + 1}."
            )
        key = str(raw_key)
        if key in labels:
            raise UserFacingNodeError(
                f"{side} table has a duplicate key at row {index + 1}."
            )
        label = str(raw_label)
        labels[key] = label if case_sensitive else label.casefold()
    return labels


class ClassificationTableScorer(TableScorer):
    def __init__(self, config: ClassificationTableScorerConfig) -> None:
        self._config = config

    async def score(self, predicted: Table, reference: Table) -> TableScoreResult:
        config = self._config
        predicted_labels = _classification_rows(
            predicted,
            label_column=config.predicted_label_column,
            key_column=config.key_column,
            side="Predicted",
            case_sensitive=config.case_sensitive,
        )
        reference_labels = _classification_rows(
            reference,
            label_column=config.reference_label_column,
            key_column=config.key_column,
            side="Reference",
            case_sensitive=config.case_sensitive,
        )
        matched_keys = predicted_labels.keys() & reference_labels.keys()
        labels = sorted(
            {predicted_labels[key] for key in matched_keys}
            | {reference_labels[key] for key in matched_keys}
        )
        indices = {label: index for index, label in enumerate(labels)}
        counts = [[0] * len(labels) for _ in labels]
        rows: list[dict[str, TableValue]] = []
        correct = 0
        for key in dict.fromkeys((*reference_labels, *predicted_labels)):
            pred = predicted_labels.get(key)
            ref = reference_labels.get(key)
            is_correct = pred == ref
            if pred is None:
                status = "missing_pred"
            elif ref is None:
                status = "extra_pred"
            else:
                counts[indices[ref]][indices[pred]] += 1
                correct += is_correct
                status = "match" if is_correct else "mismatch"
            rows.append(
                {
                    "row_key": key,
                    "predicted_label": pred,
                    "reference_label": ref,
                    "correct": is_correct,
                    "status": status,
                }
            )

        matrix = summarize_confusion_matrix(labels, counts)
        matched = len(matched_keys)
        metrics = {
            "accuracy": MetricValue(
                value=matrix.accuracy, unit="ratio", title="Accuracy"
            ),
            "macro_f1": MetricValue(
                value=matrix.macro_f1, unit="ratio", title="Macro F1"
            ),
            "micro_f1": MetricValue(
                value=matrix.micro_f1, unit="ratio", title="Micro F1"
            ),
            "matched_rows": MetricValue(
                value=float(matched),
                direction="neutral",
                unit="count",
                title="Matched rows",
            ),
            "unmatched_rows": MetricValue(
                value=float(len(rows) - matched),
                direction="neutral",
                unit="count",
                title="Unmatched rows",
            ),
        }
        aggregables: dict[str, EvalAggregable] = {
            "confusion": ConfusionMatrixAggregable(labels=labels, counts=counts),
            "accuracy": RatioAggregable(
                numerator=float(correct), denominator=float(matched), title="Accuracy"
            ),
        }
        primary_metric = "macro_f1"
        if config.positive_class:
            positive = (
                config.positive_class
                if config.case_sensitive
                else config.positive_class.casefold()
            )
            per_class = next(
                (metric for metric in matrix.per_class if metric.label == positive),
                None,
            )
            tp, fp, fn = (
                (per_class.tp, per_class.fp, per_class.fn) if per_class else (0, 0, 0)
            )
            precision, recall, f1 = (
                compute_pr_metrics(tp, fp, fn) if tp + fp + fn else (0.0, 0.0, 0.0)
            )
            primary_metric = "positive_f1"
            metrics.update(
                positive_precision=MetricValue(
                    value=precision, unit="ratio", title="Positive precision"
                ),
                positive_recall=MetricValue(
                    value=recall, unit="ratio", title="Positive recall"
                ),
                positive_f1=MetricValue(value=f1, unit="ratio", title="Positive F1"),
            )
            aggregables["positive"] = PrCountsAggregable(tp=tp, fp=fp, fn=fn)
        return TableScoreResult(
            scorer_name="eval.scorer.table_classification",
            primary_metric=primary_metric,
            metrics=metrics,
            aggregables=aggregables,
            rows=Table(
                columns=[
                    TableColumn(
                        id="row_key", title="Row key", value_type=TableValueType.TEXT
                    ),
                    TableColumn(
                        id="predicted_label",
                        title="Predicted label",
                        value_type=TableValueType.TEXT,
                    ),
                    TableColumn(
                        id="reference_label",
                        title="Reference label",
                        value_type=TableValueType.TEXT,
                    ),
                    TableColumn(
                        id="correct", title="Correct", value_type=TableValueType.BOOLEAN
                    ),
                    TableColumn(
                        id="status", title="Status", value_type=TableValueType.TEXT
                    ),
                ],
                rows=rows,
            ),
        )


class ClassificationTableScorerOutput(NodeOutput):
    scorer: ClassificationTableScorer


@EVAL.node(
    operator_id="eval.scorer.table_classification",
    version=1,
    title="Classification table scorer",
)
@final
class ClassificationTableScorerNode(
    Node[ClassificationTableScorerConfig, ScorerInput, ClassificationTableScorerOutput]
):
    """Supply a scorer that compares class labels in aligned table rows."""

    @override
    async def run(
        self,
        _context: NodeExecutionContext,
        config: ClassificationTableScorerConfig,
        _inputs: ScorerInput,
        /,
    ) -> ClassificationTableScorerOutput:
        return ClassificationTableScorerOutput(scorer=ClassificationTableScorer(config))
