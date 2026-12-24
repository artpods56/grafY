"""Evaluate georeferenced points: score predicted places against reference places."""

import json
import math
from collections.abc import Callable, Sequence
from typing import cast, final, override

from grafy_core.artifacts import JsonObject, NodeConfig, NodeInput, NodeOutput
from grafy_core.contracts.eval import (
    GeoPointMatchRecord,
    GeoPointRecord,
    GeoPointScorer,
    GeoPointScoreResult,
)
from grafy_core.contracts.metrics import EvalItemResult, evaluation_item_key
from grafy_core.contracts.table import (
    Table,
    TableColumn,
    TableColumnLookupError,
    TableValue,
    TableValueType,
    resolve_table_column,
)
from grafy_core.nodes import Node, NodeExecutionContext, UserFacingNodeError
from grafy_core.nodes.config_ui import field_ui
from grafy_core.spatial.contracts import GeoFeatureCollection
from pydantic import Field, StrictStr
from shapely import from_geojson  # pyright: ignore[reportUnknownVariableType]
from shapely.geometry.base import BaseGeometry

from grafy_plugin_gis.coordinates import require_wgs84
from grafy_plugin_gis.declaration import GIS

_parse_geojson = cast(Callable[[str], BaseGeometry], from_geojson)  # pyright: ignore[reportUnknownVariableType]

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
        require_wgs84(lon, lat, where=f"{side} places row {row_index}")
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
        raise UserFacingNodeError(f"{where} geometry could not be read") from exc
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
        require_wgs84(lon, lat, where=where)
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
