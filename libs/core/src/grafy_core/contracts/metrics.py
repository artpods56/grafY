"""Canonical evaluation artifact payloads."""

from typing import Annotated, Literal, Self, cast
from uuid import UUID

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    StrictInt,
    StrictStr,
    model_validator,
)

from grafy_core.artifacts import (
    ArtifactPreviewKind,
    ArtifactTypeKey,
    ArtifactTypeSpec,
    JsonObject,
)
from grafy_core.artifacts.declared_values import note_declaration

MetricDirection = Literal["higher_is_better", "lower_is_better", "neutral"]
MetricUnit = Literal["ratio", "percent", "count", "distance_km", "seconds", "raw"]
_FiniteFloat = Annotated[float, Field(allow_inf_nan=False)]


class MetricValue(BaseModel):
    model_config = ConfigDict(extra="forbid")

    value: float = Field(allow_inf_nan=False)
    direction: MetricDirection = "higher_is_better"
    unit: MetricUnit = "raw"
    title: StrictStr | None = None


class PrCountsAggregable(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["pr_counts"] = "pr_counts"
    tp: StrictInt = Field(ge=0)
    fp: StrictInt = Field(ge=0)
    fn: StrictInt = Field(ge=0)


class RatioAggregable(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["ratio"] = "ratio"
    numerator: float = Field(ge=0.0, allow_inf_nan=False)
    denominator: float = Field(ge=0.0, allow_inf_nan=False)
    direction: MetricDirection = "higher_is_better"
    unit: MetricUnit = "ratio"
    title: StrictStr | None = None


def _validate_confusion_matrix(labels: list[str], counts: list[list[int]]) -> None:
    size = len(labels)
    if "" in labels or len(set(labels)) != size:
        raise ValueError("Confusion matrix labels must be non-empty and unique")
    if len(counts) != size or any(len(row) != size for row in counts):
        raise ValueError("Confusion matrix dimensions must match its labels")
    if any(count < 0 for row in counts for count in row):
        raise ValueError("Confusion matrix counts must be non-negative")


class ConfusionMatrixAggregable(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["confusion_matrix"] = "confusion_matrix"
    labels: list[StrictStr]
    counts: list[list[StrictInt]]

    @model_validator(mode="after")
    def validate_matrix(self) -> Self:
        _validate_confusion_matrix(self.labels, self.counts)
        return self


class CounterAggregable(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["counter"] = "counter"
    value: float = Field(allow_inf_nan=False)
    direction: MetricDirection = "neutral"
    unit: MetricUnit = "count"
    title: StrictStr | None = None


EvalAggregable = Annotated[
    PrCountsAggregable
    | RatioAggregable
    | ConfusionMatrixAggregable
    | CounterAggregable,
    Field(discriminator="kind"),
]


def evaluation_item_key(configured: str, index: int | None, default: str) -> str:
    if not configured.strip():
        return default
    return configured if index is None else f"{configured}:{index}"


class EvalSubjectRef(BaseModel):
    model_config = ConfigDict(extra="forbid")

    artifact_id: UUID
    artifact_type: StrictStr = Field(min_length=1)
    schema_version: StrictInt = Field(ge=1)


class EvalItemResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    evaluator: StrictStr = Field(min_length=1)
    scorer: StrictStr = Field(min_length=1)
    item_key: StrictStr = Field(min_length=1)
    item_label: StrictStr | None = None
    primary_metric: StrictStr = Field(min_length=1)
    metrics: dict[StrictStr, MetricValue] = Field(min_length=1)
    aggregables: dict[StrictStr, EvalAggregable] = Field(default_factory=dict)
    passed: StrictBool | None = None
    error_summary: StrictStr | None = None
    subject_refs: dict[StrictStr, EvalSubjectRef] = Field(default_factory=dict)

    @model_validator(mode="after")
    def validate_primary_metric(self) -> Self:
        if self.primary_metric not in self.metrics:
            raise ValueError("primary_metric must be present in metrics")
        return self


class MacroMetricStats(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mean: float = Field(allow_inf_nan=False)
    median: float = Field(allow_inf_nan=False)
    min: float = Field(allow_inf_nan=False)
    max: float = Field(allow_inf_nan=False)
    std: float = Field(allow_inf_nan=False)
    count: StrictInt = Field(ge=1)
    direction: MetricDirection = "higher_is_better"
    unit: MetricUnit = "raw"
    title: StrictStr | None = None


class EvalSummaryItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    item_key: StrictStr = Field(min_length=1)
    item_label: StrictStr | None = None
    primary_value: float = Field(allow_inf_nan=False)
    metrics: dict[StrictStr, _FiniteFloat]
    passed: StrictBool | None = None
    error_summary: StrictStr | None = None
    subject_refs: dict[StrictStr, EvalSubjectRef] = Field(default_factory=dict)


class ClassMetrics(BaseModel):
    model_config = ConfigDict(extra="forbid")

    label: StrictStr = Field(min_length=1)
    support: StrictInt = Field(ge=0)
    tp: StrictInt = Field(ge=0)
    fp: StrictInt = Field(ge=0)
    fn: StrictInt = Field(ge=0)
    precision: float = Field(ge=0.0, le=1.0, allow_inf_nan=False)
    recall: float = Field(ge=0.0, le=1.0, allow_inf_nan=False)
    f1: float = Field(ge=0.0, le=1.0, allow_inf_nan=False)


class ConfusionMatrixSummary(BaseModel):
    model_config = ConfigDict(extra="forbid")

    labels: list[StrictStr]
    counts: list[list[StrictInt]]
    per_class: list[ClassMetrics]
    accuracy: float = Field(ge=0.0, le=1.0, allow_inf_nan=False)
    macro_f1: float = Field(ge=0.0, le=1.0, allow_inf_nan=False)
    micro_f1: float = Field(ge=0.0, le=1.0, allow_inf_nan=False)

    @model_validator(mode="after")
    def validate_matrix(self) -> Self:
        _validate_confusion_matrix(self.labels, self.counts)
        return self


class EvalSummary(BaseModel):
    model_config = ConfigDict(extra="forbid")

    run_label: StrictStr = Field(min_length=1)
    evaluator: StrictStr = Field(min_length=1)
    scorer: StrictStr = Field(min_length=1)
    item_count: StrictInt = Field(ge=1)
    primary_metric: StrictStr = Field(min_length=1)
    micro_metrics: dict[StrictStr, MetricValue] = Field(default_factory=dict)
    macro_metrics: dict[StrictStr, MacroMetricStats] = Field(min_length=1)
    pass_count: StrictInt | None = Field(default=None, ge=0)
    pass_rate: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False)
    confusion_matrices: dict[StrictStr, ConfusionMatrixSummary] = Field(
        default_factory=dict
    )
    worst_items: list[EvalSummaryItem] = Field(default_factory=list)
    items: list[EvalSummaryItem] = Field(default_factory=list)


class EvalCandidateSummary(BaseModel):
    model_config = ConfigDict(extra="forbid")

    label: StrictStr = Field(min_length=1)
    evaluator: StrictStr = Field(min_length=1)
    scorer: StrictStr = Field(min_length=1)
    item_count: StrictInt = Field(ge=1)
    primary_metric: StrictStr = Field(min_length=1)
    metrics: dict[StrictStr, MetricValue] = Field(min_length=1)
    deltas_vs_baseline: dict[StrictStr, _FiniteFloat] = Field(default_factory=dict)
    pass_rate: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False)


class PairedItemDelta(BaseModel):
    model_config = ConfigDict(extra="forbid")

    item_key: StrictStr = Field(min_length=1)
    item_label: StrictStr | None = None
    baseline_value: float = Field(allow_inf_nan=False)
    candidate_label: StrictStr = Field(min_length=1)
    candidate_value: float = Field(allow_inf_nan=False)
    delta: float = Field(allow_inf_nan=False)
    improved: StrictBool


class WinTieLoss(BaseModel):
    model_config = ConfigDict(extra="forbid")

    wins: StrictInt = Field(ge=0)
    ties: StrictInt = Field(ge=0)
    losses: StrictInt = Field(ge=0)


class EvalComparison(BaseModel):
    model_config = ConfigDict(extra="forbid")

    baseline_label: StrictStr = Field(min_length=1)
    primary_metric: StrictStr = Field(min_length=1)
    primary_direction: MetricDirection
    metric_names: list[StrictStr] = Field(min_length=1)
    candidates: list[EvalCandidateSummary] = Field(min_length=1)
    best_by_metric: dict[StrictStr, StrictStr] = Field(default_factory=dict)
    paired_item_count: StrictInt = Field(ge=0)
    win_tie_loss: dict[StrictStr, WinTieLoss] = Field(default_factory=dict)
    top_improvements: list[PairedItemDelta] = Field(default_factory=list)
    top_regressions: list[PairedItemDelta] = Field(default_factory=list)


EVAL_ITEM_RESULT = ArtifactTypeSpec(
    key=ArtifactTypeKey("eval.item_result", 1),
    title="Evaluation result",
    payload_schema=cast(JsonObject, EvalItemResult.model_json_schema()),
    preview_kind=ArtifactPreviewKind.EVAL_RESULT,
)
note_declaration(EvalItemResult, EVAL_ITEM_RESULT.key)
EVAL_SUMMARY = ArtifactTypeSpec(
    key=ArtifactTypeKey("eval.summary", 1),
    title="Evaluation summary",
    payload_schema=cast(JsonObject, EvalSummary.model_json_schema()),
    preview_kind=ArtifactPreviewKind.EVAL_SUMMARY,
)
note_declaration(EvalSummary, EVAL_SUMMARY.key)
EVAL_COMPARISON = ArtifactTypeSpec(
    key=ArtifactTypeKey("eval.comparison", 1),
    title="Evaluation comparison",
    payload_schema=cast(JsonObject, EvalComparison.model_json_schema()),
    preview_kind=ArtifactPreviewKind.EVAL_COMPARISON,
)
note_declaration(EvalComparison, EVAL_COMPARISON.key)
