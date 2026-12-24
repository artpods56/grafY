"""Geodesic point scorer: match predicted pins to reference pins on WGS84."""

from collections.abc import Sequence
from typing import Literal, final, override

from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.contracts.eval import (
    GeoPointMatchRecord,
    GeoPointRecord,
    GeoPointScorer,
    GeoPointScoreResult,
)
from grafy_core.contracts.eval_metrics import compute_pr_metrics
from grafy_core.contracts.metrics import (
    CounterAggregable,
    MetricValue,
    PrCountsAggregable,
    RatioAggregable,
)
from grafy_core.nodes import Node, NodeExecutionContext
from grafy_core.nodes.config_ui import field_ui, when_field_eq
from pydantic import Field

from grafy_plugin_gis.declaration import GIS
from grafy_plugin_gis.evaluation.point_matching import (
    greedy_point_assignment,
    names_match,
    optimal_point_assignment,
    pair_matrices,
)


class GeoDistanceScorerConfig(NodeConfig):
    tolerance_km: float = Field(
        default=5.0,
        gt=0.0,
        le=20_050.0,
        allow_inf_nan=False,
        title="Distance tolerance (km)",
    )
    require_name_match: bool = Field(
        default=False,
        title="Require matching name",
        json_schema_extra=field_ui(widget="switch"),
    )
    case_sensitive_names: bool = Field(
        default=False,
        title="Case-sensitive names",
        json_schema_extra=field_ui(
            widget="switch",
            visible_when=when_field_eq("require_name_match", True),
        ),
    )
    matching: Literal["optimal", "greedy"] = Field(
        default="optimal",
        title="Matching strategy",
        json_schema_extra=field_ui(widget="segmented"),
    )


class GeodesicPointScorer(GeoPointScorer):
    """Match predicted pins to reference pins on the WGS84 ellipsoid."""

    def __init__(self, config: GeoDistanceScorerConfig) -> None:
        self._config = config

    async def score(
        self, predicted: Sequence[GeoPointRecord], reference: Sequence[GeoPointRecord]
    ) -> GeoPointScoreResult:
        config = self._config
        distances, eligible = pair_matrices(
            predicted,
            reference,
            tolerance_km=config.tolerance_km,
            require_name_match=config.require_name_match,
            case_sensitive_names=config.case_sensitive_names,
        )
        if config.matching == "optimal":
            pairs = optimal_point_assignment(distances, eligible, config.tolerance_km)
        else:
            pairs = greedy_point_assignment(distances, eligible)
        matched_rows = {row for row, _column in pairs}
        matched_columns = {column for _row, column in pairs}
        matches: list[GeoPointMatchRecord] = []
        sum_dist_km = 0.0
        for row, column in sorted(pairs):
            pred = predicted[row]
            gold = reference[column]
            distance = distances[row][column]
            sum_dist_km += distance
            matches.append(
                GeoPointMatchRecord(
                    status="tp",
                    pred_key=pred.key,
                    gold_key=gold.key,
                    pred_name=pred.name,
                    gold_name=gold.name,
                    pred_longitude=pred.longitude,
                    pred_latitude=pred.latitude,
                    gold_longitude=gold.longitude,
                    gold_latitude=gold.latitude,
                    distance_km=distance,
                    name_matched=names_match(
                        pred.name,
                        gold.name,
                        case_sensitive=config.case_sensitive_names,
                    ),
                )
            )
        for row, pred in enumerate(predicted):
            if row in matched_rows:
                continue
            nearest = min(distances[row]) if reference else None
            matches.append(
                GeoPointMatchRecord(
                    status="fp",
                    pred_key=pred.key,
                    pred_name=pred.name,
                    pred_longitude=pred.longitude,
                    pred_latitude=pred.latitude,
                    distance_km=nearest,
                )
            )
        for column, gold in enumerate(reference):
            if column in matched_columns:
                continue
            matches.append(
                GeoPointMatchRecord(
                    status="fn",
                    gold_key=gold.key,
                    gold_name=gold.name,
                    gold_longitude=gold.longitude,
                    gold_latitude=gold.latitude,
                )
            )
        tp = len(pairs)
        fp = len(predicted) - tp
        fn = len(reference) - tp
        precision, recall, f1 = compute_pr_metrics(tp, fp, fn)
        mean_error_km = sum_dist_km / tp if tp else 0.0
        error_summary = None
        if fp > 0 or fn > 0:
            error_summary = (
                f"{tp} matched <= {config.tolerance_km:g} km, {fp} wrong, {fn} missed"
            )
        return GeoPointScoreResult(
            scorer_name="eval.scorer.geo_distance@1",
            primary_metric="f1",
            metrics={
                "f1": MetricValue(value=f1, unit="ratio", title="F1"),
                "precision": MetricValue(
                    value=precision, unit="ratio", title="Precision"
                ),
                "recall": MetricValue(value=recall, unit="ratio", title="Recall"),
                "mean_error_km": MetricValue(
                    value=mean_error_km,
                    direction="lower_is_better",
                    unit="distance_km",
                    title="Mean error (km)",
                ),
                "within_tolerance": MetricValue(
                    value=float(tp), unit="count", title="Within tolerance"
                ),
                "wrong_pins": MetricValue(
                    value=float(fp),
                    direction="lower_is_better",
                    unit="count",
                    title="Wrong pins",
                ),
                "missed_pins": MetricValue(
                    value=float(fn),
                    direction="lower_is_better",
                    unit="count",
                    title="Missed pins",
                ),
            },
            aggregables={
                "pr": PrCountsAggregable(tp=tp, fp=fp, fn=fn),
                "mean_error_km": RatioAggregable(
                    numerator=sum_dist_km,
                    denominator=float(tp),
                    direction="lower_is_better",
                    unit="distance_km",
                    title="Mean error (km)",
                ),
                "wrong_pins": CounterAggregable(
                    value=float(fp),
                    direction="lower_is_better",
                    unit="count",
                    title="Wrong pins",
                ),
                "missed_pins": CounterAggregable(
                    value=float(fn),
                    direction="lower_is_better",
                    unit="count",
                    title="Missed pins",
                ),
            },
            matches=matches,
            error_summary=error_summary,
        )


class GeoDistanceScorerOutput(NodeOutput):
    scorer: GeodesicPointScorer


@GIS.node(
    operator_id="eval.scorer.geo_distance",
    version=1,
    title="Geodesic distance point scorer",
)
@final
class GeodesicPointScorerNode(
    Node[GeoDistanceScorerConfig, NodeInput, GeoDistanceScorerOutput]
):
    """Supply a scorer that matches pins by WGS84 distance inside a tolerance."""

    @override
    async def run(
        self,
        _context: NodeExecutionContext,
        config: GeoDistanceScorerConfig,
        _inputs: NodeInput,
        /,
    ) -> GeoDistanceScorerOutput:
        return GeoDistanceScorerOutput(scorer=GeodesicPointScorer(config))
