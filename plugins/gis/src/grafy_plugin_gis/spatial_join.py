"""Join WGS84 points to nearby points or covering polygons."""

from bisect import bisect_left, bisect_right
from math import isfinite
from collections.abc import Callable
from typing import Literal, final, override, cast

import grafy_workbench.table.plugin as _table_plugin
from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.artifacts.lineage import PortExplicitLineage
from grafy_core.contracts.table import (
    MAX_TABLE_COLUMNS,
    Table,
    TableColumn,
    TableColumnLookupError,
    TableValue,
    TableValueType,
    resolve_table_column,
)
from grafy_core.nodes import Node, NodeExecutionContext, UserFacingNodeError
from grafy_core.nodes.config_ui import field_ui, when_field_eq
from pydantic import Field
from pyproj import Geod
from shapely import STRtree, from_wkt  # pyright: ignore[reportUnknownVariableType]
from shapely.errors import GEOSException
from shapely.geometry import Point, Polygon, MultiPolygon
from shapely.geometry.base import BaseGeometry

from grafy_plugin_gis.declaration import GIS

_ = _table_plugin.__name__
_GEOD = Geod(ellps="WGS84")
_NUMERIC = ("number", "integer", "decimal")


class SpatialJoinConfig(NodeConfig):
    mode: Literal["radius", "point_in_polygon"] = Field(
        default="radius", title="Join mode"
    )
    polygon_column: str = Field(
        default="geometry_wkt",
        title="Candidate polygons (WGS84 WKT)",
        json_schema_extra=field_ui(
            column_from_port="candidates",
            visible_when=when_field_eq("mode", "point_in_polygon"),
        ),
    )
    radius_km: float = Field(
        default=5,
        gt=0,
        allow_inf_nan=False,
        title="Radius (km)",
        json_schema_extra=field_ui(visible_when=when_field_eq("mode", "radius")),
    )
    reference_lon: str = Field(
        default="longitude",
        title="Reference longitude",
        json_schema_extra=field_ui(column_from_port="reference", column_types=_NUMERIC),
    )
    reference_lat: str = Field(
        default="latitude",
        title="Reference latitude",
        json_schema_extra=field_ui(column_from_port="reference", column_types=_NUMERIC),
    )
    candidate_lon: str = Field(
        default="longitude",
        title="Candidate longitude",
        json_schema_extra=field_ui(
            column_from_port="candidates",
            column_types=_NUMERIC,
            visible_when=when_field_eq("mode", "radius"),
        ),
    )
    candidate_lat: str = Field(
        default="latitude",
        title="Candidate latitude",
        json_schema_extra=field_ui(
            column_from_port="candidates",
            column_types=_NUMERIC,
            visible_when=when_field_eq("mode", "radius"),
        ),
    )
    include_unmatched: bool = Field(default=True, title="Keep unmatched reference rows")
    distance_column: str = Field(
        default="join_distance_km",
        min_length=1,
        max_length=255,
        title="Distance column ID",
        json_schema_extra=field_ui(visible_when=when_field_eq("mode", "radius")),
    )
    candidate_prefix: str = Field(
        default="candidate_", min_length=1, title="Candidate column prefix"
    )


class SpatialJoinInput(NodeInput):
    reference: Table
    candidates: Table


class SpatialJoinOutput(NodeOutput):
    joined: Table


def _coordinate(value: TableValue, bound: int, location: str) -> float | None:
    if value is None:
        return None
    if isinstance(value, (str, int, float)) and not isinstance(value, bool):
        try:
            number = float(value)
        except (ValueError, OverflowError):
            pass
        else:
            if isfinite(number) and abs(number) <= bound:
                return number
    raise UserFacingNodeError(
        f"{location}: expected a coordinate between {-bound} and {bound}"
    )


def _points(
    table: Table, lon: str, lat: str, port: str
) -> list[tuple[float, float] | None]:
    try:
        x = resolve_table_column(table.columns, lon)
        y = resolve_table_column(table.columns, lat)
    except TableColumnLookupError as exc:
        raise UserFacingNodeError(f"{port}: {exc}") from exc
    if x == y:
        raise UserFacingNodeError(
            f"{port}: select distinct longitude and latitude columns"
        )
    points: list[tuple[float, float] | None] = []
    for i, row in enumerate(table.rows):
        longitude = _coordinate(row[x], 180, f"{port} row {i + 1}, {x}")
        latitude = _coordinate(row[y], 90, f"{port} row {i + 1}, {y}")
        points.append(
            None if longitude is None or latitude is None else (longitude, latitude)
        )
    return points


def _joined_columns(
    reference: Table, candidates: Table, config: SpatialJoinConfig
) -> tuple[list[TableColumn], dict[str, str]]:
    if (
        len(reference.columns) + len(candidates.columns) + int(config.mode == "radius")
        > MAX_TABLE_COLUMNS
    ):
        raise UserFacingNodeError(
            f"Joined tables can contain at most {MAX_TABLE_COLUMNS} columns"
        )
    # Either side of a many-to-many join can repeat its original row keys.
    columns = [c.model_copy(update={"identity_hint": None}) for c in reference.columns]
    used = {c.id for c in columns}
    if config.mode == "radius":
        distance = config.distance_column
        if distance in used or distance != distance.strip():
            raise UserFacingNodeError(
                f"Invalid or duplicate distance column {distance!r}. Choose a different ID."
            )
        columns.append(
            TableColumn(
                id=distance,
                title="Join distance (km)",
                value_type=TableValueType.NUMBER,
            )
        )
        used.add(distance)
    fields: dict[str, str] = {}
    for col in candidates.columns:
        key = config.candidate_prefix + col.id
        if key in used or len(key) > 255 or key != key.strip():
            raise UserFacingNodeError(
                f"Invalid or duplicate column {key!r}. Change the candidate prefix."
            )
        fields[col.id] = key
        columns.append(
            TableColumn(
                id=key,
                title=f"Candidate · {col.title or col.id}"[:1024],
                value_type=col.value_type,
            )
        )
    return columns, fields


_Lookup = Callable[[float, float], list[tuple[float, int]]]


def _radius_lookup(candidates: Table, config: SpatialJoinConfig) -> _Lookup:
    points = _points(
        candidates, config.candidate_lon, config.candidate_lat, "candidates"
    )
    # One degree of latitude spans at least 110 km on WGS84, even near the poles.
    index = sorted((p[1], i, p[0]) for i, p in enumerate(points) if p is not None)
    latitudes = [item[0] for item in index]
    band = config.radius_km / 110

    def nearby(lon: float, lat: float) -> list[tuple[float, int]]:
        hits: list[tuple[float, int]] = []
        start = bisect_left(latitudes, lat - band)
        stop = bisect_right(latitudes, lat + band)
        for k in range(start, stop):
            y, j, x = index[k]
            _, _, meters = _GEOD.inv(lon, lat, x, y)
            km = float(meters) / 1000
            if km <= config.radius_km:
                hits.append((km, j))
        return hits

    return nearby


def _polygon_lookup(candidates: Table, column: str) -> _Lookup:
    try:
        key = resolve_table_column(candidates.columns, column)
    except TableColumnLookupError as exc:
        raise UserFacingNodeError(f"candidates: {exc}") from exc
    parse = cast(Callable[[str], BaseGeometry], from_wkt)
    polygons: list[Polygon | MultiPolygon] = []
    indices: list[int] = []
    for i, row in enumerate(candidates.rows):
        value = row[key]
        if value is None:
            continue
        error = f"candidates row {i + 1}, {key}: expected a valid non-empty WGS84 Polygon or MultiPolygon in WKT"
        if not isinstance(value, str):
            raise UserFacingNodeError(error)
        try:
            geometry = parse(value)
        except GEOSException as exc:
            raise UserFacingNodeError(error) from exc
        if (
            not isinstance(geometry, (Polygon, MultiPolygon))
            or geometry.is_empty
            or not geometry.is_valid
        ):
            raise UserFacingNodeError(error)
        west, south, east, north = geometry.bounds
        if west < -180 or east > 180 or south < -90 or north > 90:
            raise UserFacingNodeError(error)
        polygons.append(geometry)
        indices.append(i)
    tree = STRtree(polygons)

    def covering(lon: float, lat: float) -> list[tuple[float, int]]:
        matches = tree.query(Point(lon, lat), predicate="covered_by")
        return [(0.0, indices[int(k)]) for k in matches]

    return covering


@GIS.node(operator_id="gis.spatial_join", version=1, title="Spatial join")
@final
class SpatialJoinNode(Node[SpatialJoinConfig, SpatialJoinInput, SpatialJoinOutput]):
    """Join WGS84 points to nearby points or all polygons covering them, including boundaries."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: SpatialJoinConfig,
        inputs: SpatialJoinInput,
        /,
    ) -> SpatialJoinOutput:
        reference, candidates = inputs.reference, inputs.candidates
        refs = _points(
            reference, config.reference_lon, config.reference_lat, "reference"
        )
        columns, fields = _joined_columns(reference, candidates, config)
        by_radius = config.mode == "radius"
        lookup = (
            _radius_lookup(candidates, config)
            if by_radius
            else _polygon_lookup(candidates, config.polygon_column)
        )
        rows: list[dict[str, TableValue]] = []
        left: list[tuple[int, int]] = []
        right: list[tuple[int, int]] = []
        for i, point in enumerate(refs):
            hits = lookup(*point) if point is not None else []
            if not hits and config.include_unmatched:
                left.append((len(rows), i))
                rows.append(
                    {
                        **reference.rows[i],
                        **({config.distance_column: None} if by_radius else {}),
                        **dict.fromkeys(fields.values()),
                    }
                )
            for km, j in sorted(hits):
                left.append((len(rows), i))
                right.append((len(rows), j))
                rows.append(
                    {
                        **reference.rows[i],
                        **({config.distance_column: km} if by_radius else {}),
                        **{dst: candidates.rows[j][src] for src, dst in fields.items()},
                    }
                )
        mappings = [
            PortExplicitLineage(
                input_port=port, item_kind="row", role=role, pairs=tuple(pairs)
            )
            for port, role, pairs in (
                ("reference", "reference", left),
                ("candidates", "candidate", right),
            )
            if pairs
        ]
        if mappings:
            context.record_lineage("joined", output_kind="row", mappings=mappings)
        return SpatialJoinOutput(joined=Table(columns=columns, rows=rows))
