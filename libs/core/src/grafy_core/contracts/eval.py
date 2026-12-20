"""Service contracts for evaluation scorers."""

from collections.abc import Sequence
from enum import StrEnum
from typing import ClassVar, Literal, Protocol, runtime_checkable

from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, StrictStr

from grafy_core.contracts.ocr import TextRegion
from grafy_core.contracts.metrics import EvalAggregable, MetricValue
from grafy_core.contracts.services import service_contract
from grafy_core.contracts.table import Table


class TextScorerFeature(StrEnum):
    RATIONALE = "rationale"
    VISION = "vision"


class TextScoreResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    scorer_name: StrictStr = Field(min_length=1)
    primary_metric: StrictStr = Field(min_length=1)
    metrics: dict[StrictStr, MetricValue] = Field(min_length=1)
    aggregables: dict[StrictStr, EvalAggregable] = Field(default_factory=dict)
    passed: StrictBool | None = None
    error_summary: StrictStr | None = None
    rationale: StrictStr | None = None


@service_contract("eval.text_scorer", version=1, title="Text scorer")
@runtime_checkable
class TextScorer(Protocol):
    scorer_name: ClassVar[str]
    features: ClassVar[frozenset[TextScorerFeature]] = frozenset()

    async def score(
        self, predicted: str, reference: str | None = None
    ) -> TextScoreResult: ...


class TableScoreResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    scorer_name: StrictStr = Field(min_length=1)
    primary_metric: StrictStr = Field(min_length=1)
    metrics: dict[StrictStr, MetricValue] = Field(min_length=1)
    aggregables: dict[StrictStr, EvalAggregable] = Field(default_factory=dict)
    passed: StrictBool | None = None
    error_summary: StrictStr | None = None
    rows: Table


@service_contract("eval.table_scorer", version=1, title="Table scorer")
@runtime_checkable
class TableScorer(Protocol):
    async def score(self, predicted: Table, reference: Table) -> TableScoreResult: ...


RegionMatchStatus = Literal["tp", "fp", "fn", "split", "merge", "clipped"]


class RegionMatchRecord(BaseModel):
    model_config = ConfigDict(extra="forbid")

    pred_index: StrictInt | None = Field(default=None, ge=0)
    gold_index: StrictInt | None = Field(default=None, ge=0)
    status: RegionMatchStatus
    iou: float = Field(ge=0.0, le=1.0, allow_inf_nan=False)
    pred_area: float | None = Field(default=None, ge=0.0, allow_inf_nan=False)
    gold_area: float | None = Field(default=None, ge=0.0, allow_inf_nan=False)


class RegionScoreResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    scorer_name: StrictStr = Field(min_length=1)
    primary_metric: StrictStr = Field(min_length=1)
    metrics: dict[StrictStr, MetricValue] = Field(min_length=1)
    aggregables: dict[StrictStr, EvalAggregable] = Field(default_factory=dict)
    passed: StrictBool | None = None
    error_summary: StrictStr | None = None
    matches: list[RegionMatchRecord] = Field(default_factory=list)


@service_contract("eval.region_scorer", version=1, title="Region detection scorer")
@runtime_checkable
class RegionDetectionScorer(Protocol):
    async def score(
        self, predicted: Sequence[TextRegion], reference: Sequence[TextRegion]
    ) -> RegionScoreResult: ...


class GeoPointRecord(BaseModel):
    model_config = ConfigDict(extra="forbid")

    key: StrictStr = Field(min_length=1)
    name: StrictStr | None = None
    longitude: float = Field(ge=-180.0, le=180.0, allow_inf_nan=False)
    latitude: float = Field(ge=-90.0, le=90.0, allow_inf_nan=False)


class GeoPointMatchRecord(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: Literal["tp", "fp", "fn"]
    pred_key: StrictStr | None = None
    gold_key: StrictStr | None = None
    pred_name: StrictStr | None = None
    gold_name: StrictStr | None = None
    pred_longitude: float | None = Field(
        default=None, ge=-180.0, le=180.0, allow_inf_nan=False
    )
    pred_latitude: float | None = Field(
        default=None, ge=-90.0, le=90.0, allow_inf_nan=False
    )
    gold_longitude: float | None = Field(
        default=None, ge=-180.0, le=180.0, allow_inf_nan=False
    )
    gold_latitude: float | None = Field(
        default=None, ge=-90.0, le=90.0, allow_inf_nan=False
    )
    distance_km: float | None = Field(default=None, ge=0.0, allow_inf_nan=False)
    name_matched: StrictBool | None = None


class GeoPointScoreResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    scorer_name: StrictStr = Field(min_length=1)
    primary_metric: StrictStr = Field(min_length=1)
    metrics: dict[StrictStr, MetricValue] = Field(min_length=1)
    aggregables: dict[StrictStr, EvalAggregable] = Field(default_factory=dict)
    passed: StrictBool | None = None
    error_summary: StrictStr | None = None
    matches: list[GeoPointMatchRecord] = Field(default_factory=list)


@service_contract("eval.geo_point_scorer", version=1, title="Geo point scorer")
@runtime_checkable
class GeoPointScorer(Protocol):
    async def score(
        self, predicted: Sequence[GeoPointRecord], reference: Sequence[GeoPointRecord]
    ) -> GeoPointScoreResult: ...
