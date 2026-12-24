"""Geodesic point scoring and the operator that evaluates map pins."""

import json
import math
from collections.abc import Callable, Sequence
from typing import Literal, cast, final, override

import grafy_workbench.table.plugin as _table_plugin
from grafy_core.artifacts import JsonObject, NodeConfig, NodeInput, NodeOutput
from grafy_core.nodes.config_ui import field_ui, when_field_eq
from grafy_core.contracts.eval import (
    GeoPointMatchRecord,
    GeoPointRecord,
    GeoPointScorer,
    GeoPointScoreResult,
)
from grafy_core.artifacts.declared_values import note_declaration
from grafy_core.contracts.metrics import (
    EVAL_ITEM_RESULT,
    CounterAggregable,
    EvalItemResult,
    MetricValue,
    PrCountsAggregable,
    RatioAggregable,
    evaluation_item_key,
)
from grafy_core.nodes import Node, NodeExecutionContext, UserFacingNodeError
from grafy_core.spatial.contracts import GeoFeatureCollection
from grafy_core.contracts.table import (
    Table,
    TableColumn,
    TableColumnLookupError,
    TableValue,
    TableValueType,
    resolve_table_column,
)
from pydantic import Field, StrictStr
from pyproj import Geod
from shapely import from_geojson  # pyright: ignore[reportUnknownVariableType]
from shapely.geometry.base import BaseGeometry

import grafy_plugin_gis.nodes as _gis_nodes
from grafy_plugin_gis.declaration import GIS

# Note Table, GeoFeatureCollection, and EvalItemResult before port derivation.
_ = (_gis_nodes.__name__, _table_plugin.__name__)
note_declaration(EvalItemResult, EVAL_ITEM_RESULT.key)

_GEOD = Geod(ellps="WGS84")
_parse_geojson = cast(Callable[[str], BaseGeometry], from_geojson)

_MATCH_COLUMNS: tuple[tuple[str, str, TableValueType], ...] = (
    ("status", "Status", TableValueType.TEXT),
    ("pred_key", "Predicted key", TableValueType.TEXT),
    ("gold_key", "Reference key", TableValueType.TEXT),
    ("pred_name", "Predicted name", TableValueType.TEXT),
    ("gold_name", "Reference name", TableValueType.TEXT),
    ("distance_km", "Distance (km)", TableValueType.NUMBER),
    ("name_matched", "Name matched", TableValueType.BOOLEAN),
    ("pred_longitude", "Predicted longitude", TableValueType.NUMBER),
    ("pred_latitude", "Predicted latitude", TableValueType.NUMBER),
    ("gold_longitude", "Reference longitude", TableValueType.NUMBER),
    ("gold_latitude", "Reference latitude", TableValueType.NUMBER),
)


def _distance_km(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
    _forward_azimuth, _back_azimuth, meters = _GEOD.inv(lon1, lat1, lon2, lat2)
    distance = float(meters) / 1000.0
    if distance < 0.0:
        return 0.0
    return distance


def _names_match(left: str | None, right: str | None, *, case_sensitive: bool) -> bool:
    if left is None or right is None:
        return False
    left_text = left.strip()
    right_text = right.strip()
    if left_text == "" or right_text == "":
        return False
    if not case_sensitive:
        left_text = left_text.casefold()
        right_text = right_text.casefold()
    return left_text == right_text


def _hungarian_min(cost: list[list[float]]) -> list[int]:
    """Column assigned to each row of a square minimum-cost matrix."""

    size = len(cost)
    row_potential = [0.0] * (size + 1)
    column_potential = [0.0] * (size + 1)
    assigned_row = [0] * (size + 1)
    predecessor = [0] * (size + 1)
    for row in range(1, size + 1):
        assigned_row[0] = row
        column = 0
        minimum_slack = [math.inf] * (size + 1)
        used = [False] * (size + 1)
        while True:
            used[column] = True
            current_row = assigned_row[column]
            delta = math.inf
            next_column = 0
            for candidate in range(1, size + 1):
                if used[candidate]:
                    continue
                slack = (
                    cost[current_row - 1][candidate - 1]
                    - row_potential[current_row]
                    - column_potential[candidate]
                )
                if slack < minimum_slack[candidate]:
                    minimum_slack[candidate] = slack
                    predecessor[candidate] = column
                if minimum_slack[candidate] < delta:
                    delta = minimum_slack[candidate]
                    next_column = candidate
            for index in range(size + 1):
                if used[index]:
                    row_potential[assigned_row[index]] += delta
                    column_potential[index] -= delta
                else:
                    minimum_slack[index] -= delta
            column = next_column
            if assigned_row[column] == 0:
                break
        while True:
            previous = predecessor[column]
            assigned_row[column] = assigned_row[previous]
            column = previous
            if column == 0:
                break
    assignment = [-1] * size
    for column in range(1, size + 1):
        row = assigned_row[column]
        if row != 0:
            assignment[row - 1] = column - 1
    return assignment


def _optimal_point_assignment(
    distances: Sequence[Sequence[float]],
    eligible: Sequence[Sequence[bool]],
    tolerance_km: float,
) -> list[tuple[int, int]]:
    """Maximum-cardinality minimum-distance 1:1 assignment.

    Eligible pairs get weight ``bonus - distance`` and ineligible pairs get
    ``0``. ``bonus`` is ``tolerance * n + 1``, larger than every distance
    change in the matrix, so one extra match beats any closer assignment.
    ``tolerance + 1 - distance`` does not: one perfect match can outscore two
    matches that sit near the tolerance.
    """

    row_count = len(distances)
    column_count = len(distances[0]) if row_count else 0
    if row_count == 0 or column_count == 0:
        return []
    size = max(row_count, column_count)
    bonus = tolerance_km * size + 1.0
    cost = [[0.0] * size for _ in range(size)]
    for row in range(row_count):
        for column in range(column_count):
            if eligible[row][column]:
                cost[row][column] = distances[row][column] - bonus
    assigned = _hungarian_min(cost)
    pairs: list[tuple[int, int]] = []
    for row, column in enumerate(assigned):
        if row >= row_count or column < 0 or column >= column_count:
            continue
        if not eligible[row][column]:
            continue
        pairs.append((row, column))
    return pairs


def _greedy_point_assignment(
    distances: Sequence[Sequence[float]],
    eligible: Sequence[Sequence[bool]],
) -> list[tuple[int, int]]:
    """Closest-first 1:1 assignment of eligible pairs."""

    candidates: list[tuple[float, int, int]] = []
    for row, row_eligible in enumerate(eligible):
        for column, is_eligible in enumerate(row_eligible):
            if is_eligible:
                candidates.append((distances[row][column], row, column))
    candidates.sort()
    used_rows: set[int] = set()
    used_columns: set[int] = set()
    pairs: list[tuple[int, int]] = []
    for _distance, row, column in candidates:
        if row in used_rows or column in used_columns:
            continue
        used_rows.add(row)
        used_columns.add(column)
        pairs.append((row, column))
    return pairs


def _pair_matrices(
    predicted: Sequence[GeoPointRecord],
    reference: Sequence[GeoPointRecord],
    *,
    tolerance_km: float,
    require_name_match: bool,
    case_sensitive_names: bool,
) -> tuple[list[list[float]], list[list[bool]]]:
    distances: list[list[float]] = []
    eligible: list[list[bool]] = []
    for pred in predicted:
        distance_row: list[float] = []
        eligible_row: list[bool] = []
        for gold in reference:
            distance = _distance_km(
                pred.longitude, pred.latitude, gold.longitude, gold.latitude
            )
            names_ok = not require_name_match or _names_match(
                pred.name, gold.name, case_sensitive=case_sensitive_names
            )
            distance_row.append(distance)
            eligible_row.append(distance <= tolerance_km and names_ok)
        distances.append(distance_row)
        eligible.append(eligible_row)
    return distances, eligible


def _pr_metrics(tp: int, fp: int, fn: int) -> tuple[float, float, float]:
    if tp == fp == fn == 0:
        return 1.0, 1.0, 1.0
    precision = tp / (tp + fp) if tp + fp else 0.0
    recall = tp / (tp + fn) if tp + fn else 0.0
    f1 = (2 * tp) / (2 * tp + fp + fn)
    return precision, recall, f1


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
        distances, eligible = _pair_matrices(
            predicted,
            reference,
            tolerance_km=config.tolerance_km,
            require_name_match=config.require_name_match,
            case_sensitive_names=config.case_sensitive_names,
        )
        if config.matching == "optimal":
            pairs = _optimal_point_assignment(distances, eligible, config.tolerance_km)
        else:
            pairs = _greedy_point_assignment(distances, eligible)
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
                    name_matched=_names_match(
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
        precision, recall, f1 = _pr_metrics(tp, fp, fn)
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


class GeoDistanceScorerInput(NodeInput):
    pass


class GeoDistanceScorerOutput(NodeOutput):
    scorer: GeodesicPointScorer


@GIS.node(
    operator_id="eval.scorer.geo_distance",
    version=1,
    title="Geodesic distance point scorer",
)
@final
class GeodesicPointScorerNode(
    Node[GeoDistanceScorerConfig, GeoDistanceScorerInput, GeoDistanceScorerOutput]
):
    """Supply a scorer that matches pins by WGS84 distance inside a tolerance."""

    @override
    async def run(
        self,
        _context: NodeExecutionContext,
        config: GeoDistanceScorerConfig,
        _inputs: GeoDistanceScorerInput,
        /,
    ) -> GeoDistanceScorerOutput:
        return GeoDistanceScorerOutput(scorer=GeodesicPointScorer(config))


class EvalGeoPointsConfig(NodeConfig):
    predicted_lon_column: StrictStr = Field(
        default="longitude",
        min_length=1,
        title="Predicted longitude column",
        json_schema_extra=field_ui(
            column_from_port="predicted", column_types=("number", "integer", "decimal")
        ),
    )
    predicted_lat_column: StrictStr = Field(
        default="latitude",
        min_length=1,
        title="Predicted latitude column",
        json_schema_extra=field_ui(
            column_from_port="predicted", column_types=("number", "integer", "decimal")
        ),
    )
    predicted_name_column: StrictStr = Field(
        default="text",
        title="Predicted name column",
        json_schema_extra=field_ui(
            column_from_port="predicted", column_types=("text",)
        ),
    )
    predicted_key_column: StrictStr = Field(
        default="",
        title="Predicted key column",
        json_schema_extra=field_ui(column_from_port="predicted"),
    )
    reference_lon_column: StrictStr = Field(
        default="longitude",
        min_length=1,
        title="Reference longitude column",
        json_schema_extra=field_ui(
            column_from_port="reference", column_types=("number", "integer", "decimal")
        ),
    )
    reference_lat_column: StrictStr = Field(
        default="latitude",
        min_length=1,
        title="Reference latitude column",
        json_schema_extra=field_ui(
            column_from_port="reference", column_types=("number", "integer", "decimal")
        ),
    )
    reference_name_column: StrictStr = Field(
        default="name",
        title="Reference name column",
        json_schema_extra=field_ui(
            column_from_port="reference", column_types=("text",)
        ),
    )
    reference_key_column: StrictStr = Field(
        default="",
        title="Reference key column",
        json_schema_extra=field_ui(column_from_port="reference"),
    )
    item_key: StrictStr = ""
    item_label: StrictStr | None = None


class EvalGeoPointsInput(NodeInput):
    predicted: GeoFeatureCollection | Table = Field(title="Predicted places")
    reference: GeoFeatureCollection | Table = Field(title="Reference places")
    scorer: GeoPointScorer = Field(title="Point scorer")


class EvalGeoPointsOutput(NodeOutput):
    result: EvalItemResult = Field(title="Evaluation result")
    diff_features: GeoFeatureCollection = Field(title="Pin diff features")
    matches: Table = Field(title="Point matches")


def _require_column(
    columns: Sequence[TableColumn], reference: str, *, side: str
) -> str:
    try:
        return resolve_table_column(columns, reference)
    except TableColumnLookupError as exc:
        raise UserFacingNodeError(f"{side} places: {exc}") from exc


def _optional_column(
    columns: Sequence[TableColumn],
    reference: str,
    *,
    side: str,
    required: bool,
) -> str | None:
    if reference == "":
        return None
    try:
        return resolve_table_column(columns, reference)
    except TableColumnLookupError as exc:
        if required:
            raise UserFacingNodeError(f"{side} places: {exc}") from exc
        return None


def _table_coordinate(
    value: TableValue, *, side: str, row_index: int, column: str
) -> float | None:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int | float):
        raise UserFacingNodeError(
            f"{side} places row {row_index} column {column!r} must be a finite number."
        )
    number = float(value)
    if not math.isfinite(number):
        raise UserFacingNodeError(
            f"{side} places row {row_index} column {column!r} must be a finite number."
        )
    return number


def _require_wgs84(lon: float, lat: float, *, where: str) -> None:
    if -180.0 <= lon <= 180.0 and -90.0 <= lat <= 90.0:
        return
    raise UserFacingNodeError(
        f"{where} coordinates ({lon:g}, {lat:g}) are outside WGS84."
    )


def _table_key(value: TableValue, *, side: str, row_index: int) -> str:
    if isinstance(value, str) and value.strip():
        return value.strip()
    if isinstance(value, int) and not isinstance(value, bool):
        return str(value)
    if isinstance(value, float) and math.isfinite(value):
        return str(value)
    if value is None or value == "":
        return f"row:{row_index}"
    raise UserFacingNodeError(
        f"{side} places row {row_index} key must be text or a number."
    )


def _table_name(value: TableValue) -> str | None:
    if isinstance(value, str):
        return value
    return None


def _points_from_table(
    table: Table,
    *,
    lon_column: str,
    lat_column: str,
    name_column: str,
    key_column: str,
    side: str,
) -> list[GeoPointRecord]:
    columns = table.columns
    lon_id = _require_column(columns, lon_column, side=side)
    lat_id = _require_column(columns, lat_column, side=side)
    name_id = _optional_column(columns, name_column, side=side, required=False)
    key_id = _optional_column(columns, key_column, side=side, required=True)
    points: list[GeoPointRecord] = []
    for row_index, row in enumerate(table.rows):
        lon = _table_coordinate(
            row[lon_id], side=side, row_index=row_index, column=lon_column
        )
        lat = _table_coordinate(
            row[lat_id], side=side, row_index=row_index, column=lat_column
        )
        if lon is None or lat is None:
            continue
        _require_wgs84(lon, lat, where=f"{side} places row {row_index}")
        name = _table_name(row[name_id]) if name_id is not None else None
        key = (
            _table_key(row[key_id], side=side, row_index=row_index)
            if key_id is not None
            else f"row:{row_index}"
        )
        points.append(GeoPointRecord(key=key, name=name, longitude=lon, latitude=lat))
    return points


def _json_coordinate(value: object, *, where: str) -> float:
    if isinstance(value, bool) or not isinstance(value, int | float):
        raise UserFacingNodeError(f"{where} coordinates must be finite numbers.")
    number = float(value)
    if not math.isfinite(number):
        raise UserFacingNodeError(f"{where} coordinates must be finite numbers.")
    return number


def _point_coordinates(geometry: JsonObject, *, where: str) -> tuple[float, float]:
    raw_coordinates = geometry.get("coordinates")
    if not isinstance(raw_coordinates, list):
        raise UserFacingNodeError(f"{where} point is missing longitude and latitude.")
    coordinates = cast(list[object], raw_coordinates)
    if len(coordinates) < 2:
        raise UserFacingNodeError(f"{where} point is missing longitude and latitude.")
    return (
        _json_coordinate(coordinates[0], where=where),
        _json_coordinate(coordinates[1], where=where),
    )


def _centroid_coordinates(geometry: JsonObject, *, where: str) -> tuple[float, float]:
    try:
        parsed = _parse_geojson(json.dumps(geometry))
        if parsed.is_empty:
            raise ValueError("geometry is empty")
        centroid = parsed.centroid
        if centroid.is_empty:
            raise ValueError("geometry has no centroid")
        lon = float(centroid.x)
        lat = float(centroid.y)
    except Exception as exc:
        raise UserFacingNodeError(f"{where} geometry could not be read: {exc}") from exc
    if not math.isfinite(lon) or not math.isfinite(lat):
        raise UserFacingNodeError(f"{where} centroid is not finite.")
    return lon, lat


def _text_key(value: object) -> str | None:
    if isinstance(value, str) and value.strip():
        return value.strip()
    if isinstance(value, int) and not isinstance(value, bool):
        return str(value)
    if isinstance(value, float) and math.isfinite(value):
        return str(value)
    return None


def _points_from_features(
    collection: GeoFeatureCollection,
    *,
    name_column: str,
    key_column: str,
    side: str,
) -> list[GeoPointRecord]:
    points: list[GeoPointRecord] = []
    for index, feature in enumerate(collection.features):
        geometry = feature.get("geometry")
        if geometry is None:
            continue
        if not isinstance(geometry, dict):
            raise UserFacingNodeError(
                f"{side} feature {index} geometry must be a GeoJSON object."
            )
        where = f"{side} feature {index}"
        typed_geometry = cast(JsonObject, geometry)
        if typed_geometry.get("type") == "Point":
            lon, lat = _point_coordinates(typed_geometry, where=where)
        else:
            lon, lat = _centroid_coordinates(typed_geometry, where=where)
        _require_wgs84(lon, lat, where=where)
        raw_properties = feature.get("properties")
        properties = (
            cast(dict[str, object], raw_properties)
            if isinstance(raw_properties, dict)
            else {}
        )
        name = None
        if name_column:
            raw_name = properties.get(name_column)
            if isinstance(raw_name, str):
                name = raw_name
        key = _text_key(properties.get(key_column)) if key_column else None
        if key is None:
            key = _text_key(feature.get("id"))
        if key is None:
            key = f"feature:{index}"
        points.append(GeoPointRecord(key=key, name=name, longitude=lon, latitude=lat))
    return points


def _extract_points(
    value: GeoFeatureCollection | Table,
    *,
    lon_column: str,
    lat_column: str,
    name_column: str,
    key_column: str,
    side: str,
) -> list[GeoPointRecord]:
    if isinstance(value, Table):
        return _points_from_table(
            value,
            lon_column=lon_column,
            lat_column=lat_column,
            name_column=name_column,
            key_column=key_column,
            side=side,
        )
    return _points_from_features(
        value, name_column=name_column, key_column=key_column, side=side
    )


def _pin_coordinates(record: GeoPointMatchRecord) -> tuple[float, float]:
    if record.status == "fn":
        lon, lat = record.gold_longitude, record.gold_latitude
    else:
        lon, lat = record.pred_longitude, record.pred_latitude
    if lon is None or lat is None:
        raise UserFacingNodeError("A point match is missing coordinates for its pin.")
    return lon, lat


def _diff_features(records: Sequence[GeoPointMatchRecord]) -> GeoFeatureCollection:
    features: list[JsonObject] = []
    for record in records:
        lon, lat = _pin_coordinates(record)
        properties: JsonObject = {
            "status": record.status,
            "pred_key": record.pred_key,
            "gold_key": record.gold_key,
            "pred_name": record.pred_name,
            "gold_name": record.gold_name,
            "distance_km": record.distance_km,
            "name_matched": record.name_matched,
            "gold_longitude": record.gold_longitude,
            "gold_latitude": record.gold_latitude,
        }
        features.append(
            {
                "type": "Feature",
                "geometry": {"type": "Point", "coordinates": [lon, lat]},
                "properties": properties,
            }
        )
    return GeoFeatureCollection.from_features(features, source_name="eval.geo_points")


def _matches_table(records: Sequence[GeoPointMatchRecord]) -> Table:
    rows: list[dict[str, TableValue]] = []
    for record in records:
        rows.append(
            {
                "status": record.status,
                "pred_key": record.pred_key,
                "gold_key": record.gold_key,
                "pred_name": record.pred_name,
                "gold_name": record.gold_name,
                "distance_km": record.distance_km,
                "name_matched": record.name_matched,
                "pred_longitude": record.pred_longitude,
                "pred_latitude": record.pred_latitude,
                "gold_longitude": record.gold_longitude,
                "gold_latitude": record.gold_latitude,
            }
        )
    return Table(
        columns=[
            TableColumn(id=column_id, title=title, value_type=value_type)
            for column_id, title, value_type in _MATCH_COLUMNS
        ],
        rows=rows,
    )


def _item_result(
    *,
    context: NodeExecutionContext,
    config: EvalGeoPointsConfig,
    score: GeoPointScoreResult,
) -> EvalItemResult:
    item_index = 0 if context.invocation_index is None else context.invocation_index
    item_key = evaluation_item_key(
        config.item_key, context.invocation_index, f"item:{item_index}"
    )
    return EvalItemResult(
        evaluator="eval.geo_points",
        scorer=score.scorer_name,
        item_key=item_key,
        item_label=config.item_label,
        primary_metric=score.primary_metric,
        metrics=score.metrics,
        aggregables=score.aggregables,
        passed=score.passed,
        error_summary=score.error_summary,
    )


@GIS.node(
    operator_id="eval.geo_points",
    version=1,
    title="Evaluate georeferenced points",
    index_sensitive=True,
)
@final
class EvalGeoPointsNode(
    Node[EvalGeoPointsConfig, EvalGeoPointsInput, EvalGeoPointsOutput]
):
    """Score predicted places against reference places and list every pin."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: EvalGeoPointsConfig,
        inputs: EvalGeoPointsInput,
        /,
    ) -> EvalGeoPointsOutput:
        predicted = _extract_points(
            inputs.predicted,
            lon_column=config.predicted_lon_column,
            lat_column=config.predicted_lat_column,
            name_column=config.predicted_name_column,
            key_column=config.predicted_key_column,
            side="Predicted",
        )
        reference = _extract_points(
            inputs.reference,
            lon_column=config.reference_lon_column,
            lat_column=config.reference_lat_column,
            name_column=config.reference_name_column,
            key_column=config.reference_key_column,
            side="Reference",
        )
        score = await inputs.scorer.score(predicted, reference)
        return EvalGeoPointsOutput(
            result=_item_result(context=context, config=config, score=score),
            diff_features=_diff_features(score.matches),
            matches=_matches_table(score.matches),
        )
