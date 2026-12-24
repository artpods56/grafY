"""Join WGS84 points to nearby points or covering polygons."""

import asyncio
from bisect import bisect_left, bisect_right
from collections.abc import Callable, Iterator
from itertools import pairwise
from math import asin, cos, degrees, inf, radians, sin
from typing import Literal, cast, final, override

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
from grafy_core.nodes.config_ui import (
    field_ui,
    when_all,
    when_field_eq,
    when_port_artifact_type,
)
from grafy_core.plugins import NodeCachePolicy
from grafy_core.spatial.contracts import GeoFeatureCollection
from pydantic import Field
from pyproj import Geod
from shapely import STRtree, from_wkt  # pyright: ignore[reportUnknownVariableType]
from shapely.errors import GEOSException
from shapely.geometry import MultiPolygon, Point, Polygon, box, shape
from shapely.geometry.base import BaseGeometry, BaseMultipartGeometry

from grafy_plugin_gis.coordinates import finite_coordinate
from grafy_plugin_gis.declaration import GIS
from grafy_plugin_gis.table_types import infer_table_value_type

_GEOD = Geod(ellps="WGS84")
_NUMERIC = ("number", "integer", "decimal")


_TABLE_CANDIDATES = when_port_artifact_type(
    "candidates", not_in=("geo.feature_collection@1",), when_unconnected="show"
)


class SpatialJoinConfig(NodeConfig):
    mode: Literal["radius", "point_in_polygon"] = Field(
        default="radius", title="Join mode"
    )
    polygon_column: str = Field(
        default="geometry_wkt",
        title="Candidate polygons (WGS84 WKT)",
        json_schema_extra=field_ui(
            column_from_port="candidates",
            visible_when=when_all(
                when_field_eq("mode", "point_in_polygon"), _TABLE_CANDIDATES
            ),
        ),
    )
    boundary_tolerance_m: float = Field(
        default=0,
        ge=0,
        le=100,
        title="Boundary tolerance (m)",
        json_schema_extra=field_ui(
            visible_when=when_field_eq("mode", "point_in_polygon")
        ),
    )
    max_rows: int = Field(
        default=100_000, ge=1, le=1_000_000, title="Maximum output rows"
    )
    radius_km: float = Field(
        default=5,
        gt=0,
        le=1_000,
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
            visible_when=when_all(when_field_eq("mode", "radius"), _TABLE_CANDIDATES),
        ),
    )
    candidate_lat: str = Field(
        default="latitude",
        title="Candidate latitude",
        json_schema_extra=field_ui(
            column_from_port="candidates",
            column_types=_NUMERIC,
            visible_when=when_all(when_field_eq("mode", "radius"), _TABLE_CANDIDATES),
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
    candidates: Table | GeoFeatureCollection = Field(
        description="Use Point features for radius joins and Polygon or MultiPolygon features for polygon joins. Null geometries are skipped."
    )


class SpatialJoinOutput(NodeOutput):
    joined: Table


def _coordinate(value: TableValue, bound: int, location: str) -> float | None:
    if value is None:
        return None
    error = f"{location}: expected a coordinate between {-bound} and {bound}"
    try:
        number = finite_coordinate(value)
    except ValueError as exc:
        raise UserFacingNodeError(error) from exc
    if abs(number) > bound:
        raise UserFacingNodeError(error)
    return number


def _points(
    table: Table, lon: str, lat: str, port: str
) -> list[tuple[float, float] | None]:
    try:
        x = resolve_table_column(table.columns, lon)
        y = resolve_table_column(table.columns, lat)
    except TableColumnLookupError as exc:
        raise UserFacingNodeError(f"{port}: {str(exc):.900}") from exc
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


def _feature_properties(
    collection: GeoFeatureCollection,
) -> tuple[list[TableColumn], list[dict[str, TableValue]]]:
    columns: dict[str, TableColumn] = {}
    values: dict[str, list[TableValue]] = {}
    rows: list[dict[str, TableValue]] = []
    for i, feature in enumerate(collection.features):
        raw = feature.get("properties")
        if raw is None:
            rows.append({})
            continue
        if not isinstance(raw, dict):
            raise UserFacingNodeError(
                f"candidates feature {i + 1}: expected an object or null for properties"
            )
        properties = cast(dict[str, TableValue], raw)
        for key, value in properties.items():
            if key not in columns:
                if len(columns) >= MAX_TABLE_COLUMNS:
                    raise UserFacingNodeError(
                        f"Joined tables can contain at most {MAX_TABLE_COLUMNS} columns"
                    )
                try:
                    columns[key] = TableColumn(id=key, title=key)
                except ValueError as exc:
                    raise UserFacingNodeError(
                        f"candidates feature {i + 1}: invalid property name for a table column"
                    ) from exc
                values[key] = []
            values[key].append(value)
        rows.append(properties)

    for key, column in columns.items():
        column.value_type = infer_table_value_type(values[key])
    return list(columns.values()), rows


def _joined_columns(
    reference: Table, candidate_columns: list[TableColumn], config: SpatialJoinConfig
) -> tuple[list[TableColumn], dict[str, str]]:
    if (
        len(reference.columns) + len(candidate_columns) + int(config.mode == "radius")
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
                f"Invalid or duplicate distance column {distance!r:.300}. Choose a different ID."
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
    for col in candidate_columns:
        key = config.candidate_prefix + col.id
        if key in used or len(key) > 255 or key != key.strip():
            raise UserFacingNodeError(
                f"Invalid or duplicate column {key!r:.300}. Change the candidate prefix."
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


def _feature_geometries(
    collection: GeoFeatureCollection, expected: str
) -> Iterator[tuple[int, BaseGeometry]]:
    for i, feature in enumerate(collection.features):
        raw = feature.get("geometry")
        if raw is None:
            continue
        error = f"candidates feature {i + 1}: expected a valid non-empty {expected} geometry"
        try:
            geometry = shape(cast(dict[str, object], raw))
        except (GEOSException, ValueError, TypeError, IndexError) as exc:
            raise UserFacingNodeError(error) from exc
        if geometry.is_empty or not geometry.is_valid:
            raise UserFacingNodeError(error)
        yield i, geometry


def _radius_lookup(
    candidates: Table | GeoFeatureCollection, config: SpatialJoinConfig
) -> _Lookup:
    index: list[tuple[float, int, float]]
    if isinstance(candidates, Table):
        points = _points(
            candidates, config.candidate_lon, config.candidate_lat, "candidates"
        )
        index = [(p[1], i, p[0]) for i, p in enumerate(points) if p is not None]
    else:
        index = []
        for i, geometry in _feature_geometries(candidates, "Point"):
            if not isinstance(geometry, Point):
                raise UserFacingNodeError(
                    f"candidates feature {i + 1}: radius joins require Point geometry"
                )
            index.append((geometry.y, i, geometry.x))
    index.sort()
    # One degree of latitude spans at least 110 km on WGS84, even near the poles.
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


def _polygons(
    candidates: Table | GeoFeatureCollection, column: str
) -> Iterator[tuple[int, Polygon | MultiPolygon]]:
    if isinstance(candidates, GeoFeatureCollection):
        for i, geometry in _feature_geometries(candidates, "Polygon or MultiPolygon"):
            if not isinstance(geometry, Polygon | MultiPolygon):
                raise UserFacingNodeError(
                    f"candidates feature {i + 1}: polygon joins require Polygon or MultiPolygon geometry"
                )
            yield i, geometry
        return

    try:
        key = resolve_table_column(candidates.columns, column)
    except TableColumnLookupError as exc:
        raise UserFacingNodeError(f"candidates: {str(exc):.900}") from exc
    parse = cast(Callable[[str], BaseGeometry], from_wkt)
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
        yield i, geometry


def _search_windows(lon: float, lat: float, tolerance: float) -> list[Polygon]:
    # WGS84 spans at least 110 km per degree of meridian. Bound the resulting
    # spherical cap by its tangent meridians, or all longitudes at a pole.
    dy = tolerance / 110_000
    south, north = max(-90.0, lat - dy), min(90.0, lat + dy)
    if south == -90 or north == 90:
        return [box(-180, south, 180, north)]
    dx = degrees(asin(min(1.0, sin(radians(dy)) / cos(radians(lat)))))
    west, east = lon - dx, lon + dx
    if west < -180:
        return [box(west + 360, south, 180, north), box(-180, south, east, north)]
    if east > 180:
        return [box(west, south, 180, north), box(-180, south, east - 360, north)]
    return [box(west, south, east, north)]


def _boundary_distance_m(lon: float, lat: float, boundary: BaseGeometry) -> float:
    """Minimize WGS84 distance along clipped, linear lon/lat segments."""
    if boundary.is_empty:
        return inf
    if isinstance(boundary, BaseMultipartGeometry):
        multi = cast("BaseMultipartGeometry[BaseGeometry]", boundary)
        return min(_boundary_distance_m(lon, lat, part) for part in multi.geoms)

    def distance(x: float, y: float) -> float:
        return float(_GEOD.inv(lon, lat, x, y)[2])

    # Only polar windows span many degrees. Subdivide there so a search
    # interval stays local even when a ring runs around the entire pole.
    coords = [(float(c[0]), float(c[1])) for c in boundary.segmentize(5).coords]
    best = min(distance(x, y) for x, y in coords)
    for (x0, y0), (x1, y1) in pairwise(coords):
        # Ternary search shrinks a 200 m segment to under a millimetre.
        for _ in range(32):
            dx, dy = (x1 - x0) / 3, (y1 - y0) / 3
            left = distance(x0 + dx, y0 + dy)
            right = distance(x1 - dx, y1 - dy)
            best = min(best, left, right)
            if left < right:
                x1, y1 = x1 - dx, y1 - dy
            else:
                x0, y0 = x0 + dx, y0 + dy
    return best


def _polygon_lookup(
    candidates: Table | GeoFeatureCollection, config: SpatialJoinConfig
) -> _Lookup:
    polygons: list[Polygon | MultiPolygon] = []
    indices: list[int] = []
    for i, polygon in _polygons(candidates, config.polygon_column):
        polygons.append(polygon)
        indices.append(i)
    tree = STRtree(polygons)
    tolerance = config.boundary_tolerance_m

    def covering(lon: float, lat: float) -> list[tuple[float, int]]:
        point = Point(lon, lat)
        if not tolerance:
            matches = tree.query(point, predicate="covered_by")
            return [(0.0, indices[int(k)]) for k in matches]

        windows = _search_windows(lon, lat, tolerance)
        nearby = {int(k) for window in windows for k in tree.query(window)}
        hits: list[tuple[float, int]] = []
        for j in nearby:
            polygon = polygons[j]
            if polygon.covers(point):
                hits.append((0.0, indices[j]))
                continue
            boundary = polygon.boundary
            meters = min(
                _boundary_distance_m(lon, lat, boundary.intersection(window))
                for window in windows
            )
            if meters <= tolerance:
                hits.append((meters / 1000, indices[j]))
        return hits

    return covering


def _join(
    config: SpatialJoinConfig, inputs: SpatialJoinInput
) -> tuple[SpatialJoinOutput, list[PortExplicitLineage]]:
    reference, candidates = inputs.reference, inputs.candidates
    refs = _points(reference, config.reference_lon, config.reference_lat, "reference")
    if isinstance(candidates, Table):
        candidate_columns, candidate_rows = candidates.columns, candidates.rows
    else:
        candidate_columns, candidate_rows = _feature_properties(candidates)
    columns, fields = _joined_columns(reference, candidate_columns, config)
    by_radius = config.mode == "radius"
    lookup = (
        _radius_lookup(candidates, config)
        if by_radius
        else _polygon_lookup(candidates, config)
    )
    rows: list[dict[str, TableValue]] = []
    left: list[tuple[int, int]] = []
    right: list[tuple[int, int]] = []
    for i, point in enumerate(refs):
        hits = lookup(*point) if point is not None else []
        if not hits and not config.include_unmatched:
            continue
        for km, j in sorted(hits) or [(None, None)]:
            if len(rows) >= config.max_rows:
                raise UserFacingNodeError(
                    f"Spatial join exceeds the configured limit of {config.max_rows} rows."
                )
            left.append((len(rows), i))
            if j is not None:
                right.append((len(rows), j))
            candidate = candidate_rows[j] if j is not None else {}
            rows.append(
                {
                    **reference.rows[i],
                    **({config.distance_column: km} if by_radius else {}),
                    **{dst: candidate.get(src) for src, dst in fields.items()},
                }
            )
    mappings = [
        PortExplicitLineage(
            input_port=port,
            item_kind="feature"
            if port == "candidates" and isinstance(candidates, GeoFeatureCollection)
            else "row",
            role=role,
            pairs=tuple(pairs),
        )
        for port, role, pairs in (
            ("reference", "reference", left),
            ("candidates", "candidate", right),
        )
        if pairs
    ]
    return SpatialJoinOutput(joined=Table(columns=columns, rows=rows)), mappings


@GIS.node(
    operator_id="gis.spatial_join",
    version=1,
    title="Spatial join",
    cache_policy=NodeCachePolicy.EXACT,
)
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
        output, mappings = await asyncio.to_thread(_join, config, inputs)
        if mappings:
            context.record_lineage("joined", output_kind="row", mappings=mappings)
        return output
