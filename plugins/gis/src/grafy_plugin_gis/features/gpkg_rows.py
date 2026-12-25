"""Decode GeoPackage feature rows into WGS84 GeoJSON features.

The GP binary header and the WKB scanner run before shapely sees any bytes:
GeometryCollections nested deeply enough crash shapely's parser in a way
``try/except`` cannot catch, so the iterative scan refuses them first. Every
selected column is qualified with a table alias so SQLite cannot read an
unknown quoted name as a string literal.
"""

import json
import math
import sqlite3
import struct
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from typing import Final, Protocol, cast

import shapely
from pyproj import CRS, Transformer
from shapely import (
    force_2d,  # pyright: ignore[reportUnknownVariableType]
    from_wkb,  # pyright: ignore[reportUnknownVariableType]
    to_geojson,  # pyright: ignore[reportUnknownVariableType]
)
from shapely.geometry.base import BaseGeometry
from shapely.ops import transform as transform_geometry

from grafy_core.artifacts import JsonObject
from grafy_core.nodes import UserFacingNodeError
from grafy_core.spatial.geopackage import (
    GEOPACKAGE_MAX_COLUMNS,
    GeoPackageError,
    GeoPackageLayer,
    quote_identifier,
    resolve_coordinate_system,
)

_from_wkb = cast(Callable[[bytes], BaseGeometry], from_wkb)
_force_2d = cast(Callable[[BaseGeometry], BaseGeometry], force_2d)
_to_geojson = cast(Callable[[BaseGeometry], str], to_geojson)
_transform_coordinates = cast(
    Callable[[BaseGeometry, Callable[..., object]], BaseGeometry],
    shapely.transform,  # pyright: ignore[reportUnknownMemberType]
)

GPKG_READ_TIMEOUT_SECONDS: Final = 60.0
"""Budget for one whole layer read: SQLite, scanning and reprojection together."""

MAX_TOTAL_VERTICES: Final = 2_000_000
"""Most vertices, rings and parts one layer read decodes before it is refused."""

GEOMETRY_PART_COST: Final = 16
"""Work for each part or ring after a geometry's first of each.

Every one becomes several objects in GEOS and again in GeoJSON, far more memory
than a vertex. A row's first part and first ring cost one, like a vertex, and the
feature limit bounds those.
"""

MAX_TOTAL_PROPERTY_BYTES: Final = 64 * 1024 * 1024
"""Most property names and values one layer read keeps before it is refused."""

MAX_VIEW_ROW_BYTES: Final = 128 * 1024 * 1024
"""A view's per-value limit is this divided by the columns read."""

MAX_WKB_NESTING_DEPTH: Final = 8
"""Deepest GeometryCollection nesting the scanner accepts before shapely runs."""

_MAX_SAFE_INTEGER: Final = 2**53 - 1
_ENVELOPE_SIZES: Final = (0, 32, 48, 48, 64)
_BYTE_ORDERS: Final[dict[int, str]] = {0: ">", 1: "<"}
# A property costs a dict entry even when its value is null.
_PROPERTY_OVERHEAD_BYTES: Final = 8
# Reprojection can overshoot the antimeridian or a pole by rounding error.
_WGS84_TOLERANCE: Final = 1e-9
_CURVED_TYPES: Final = frozenset(range(8, 18))
_LAYER_NAME_IN_MESSAGE: Final = 80
_TRUNCATED = "A geometry in this layer is truncated."


class GpkgRowError(UserFacingNodeError):
    """A GeoPackage layer's rows could not be decoded into WGS84 features."""


class _CoordinateArray(Protocol):
    """The part of the NumPy array ``shapely.transform`` passes that is used."""

    def clip(
        self, lower: tuple[float, float], upper: tuple[float, float], /
    ) -> object: ...


def _clip_to_wgs84(coordinates: _CoordinateArray) -> object:
    return coordinates.clip((-180.0, -90.0), (180.0, 90.0))


class _GeometryBudgetExceeded(GpkgRowError):
    pass


def _check_work(work: int, max_work: int) -> None:
    if work > max_work:
        raise _GeometryBudgetExceeded(
            "A geometry in this layer has too many vertices, rings and parts."
        )


def _short_layer_name(name: str) -> str:
    if len(name) <= _LAYER_NAME_IN_MESSAGE:
        return name
    return name[: _LAYER_NAME_IN_MESSAGE - 3] + "..."


def decode_gpkg_header(blob: bytes) -> tuple[bool, int]:
    """Validate a GeoPackage binary header; return ``(is_empty, wkb_offset)``.

    The header's own ``srs_id`` and envelope are skipped without being read:
    the geometry column's SRS, from the file's metadata, is authoritative.
    """

    if len(blob) < 8 or blob[:2] != b"GP":
        raise GpkgRowError("A geometry in this layer is not GeoPackage binary.")
    if blob[2] != 0:
        raise GpkgRowError(
            "A geometry in this layer uses an unsupported GeoPackage binary version."
        )
    flags = blob[3]
    envelope_code = (flags >> 1) & 0b111
    if envelope_code >= len(_ENVELOPE_SIZES):
        raise GpkgRowError("A geometry in this layer has an invalid envelope.")
    if flags & 0x20:
        raise GpkgRowError(
            "Extended GeoPackage geometry is not supported; re-save the file "
            "with standard geometry."
        )
    wkb_offset = 8 + _ENVELOPE_SIZES[envelope_code]
    if len(blob) < wkb_offset:
        raise GpkgRowError(_TRUNCATED)
    return bool(flags & 0x10), wkb_offset


def scan_wkb(
    blob: bytes,
    *,
    max_depth: int = MAX_WKB_NESTING_DEPTH,
    max_work: int = MAX_TOTAL_VERTICES,
) -> int:
    """Count the work in one WKB geometry, refusing anything unsafe.

    Runs before ``shapely.from_wkb``. The work is every vertex, polygon ring and
    child geometry, since each becomes an object even when it is empty. All but
    the first child and the first ring cost ``GEOMETRY_PART_COST``. The scan
    stops as soon as it passes ``max_work``. It is iterative with an explicit
    stack, reads the byte order per geometry, supports ISO (1000/2000/3000)
    and EWKB dimension flags, accepts geometry types 1-7 only, checks every
    declared count against the remaining bytes, and refuses trailing bytes.
    """

    pos = 0
    work = 0
    cheap_parts = 1
    cheap_rings = 1
    size = len(blob)
    stack = [1]
    while stack:
        top = stack[-1]
        if top == 0:
            stack.pop()
            continue
        stack[-1] = top - 1
        if pos + 5 > size:
            raise GpkgRowError(_TRUNCATED)
        order = _BYTE_ORDERS.get(blob[pos])
        if order is None:
            raise GpkgRowError("A geometry in this layer has an invalid byte order.")
        (raw_type,) = cast(tuple[int], struct.unpack_from(order + "I", blob, pos + 1))
        pos += 5
        iso_variant, kind = divmod(raw_type & 0x1FFFFFFF, 1000)
        if iso_variant > 3 or (iso_variant and (raw_type & 0xE0000000)):
            raise GpkgRowError("A geometry in this layer has an invalid type.")
        dims = (
            2
            + bool(raw_type & 0x80000000)
            + bool(raw_type & 0x40000000)
            + (0, 1, 1, 2)[iso_variant]
        )
        if raw_type & 0x20000000:
            # EWKB SRID word; the layer's SRS stays authoritative.
            if pos + 4 > size:
                raise GpkgRowError(_TRUNCATED)
            pos += 4
        if kind == 1:
            if pos + 8 * dims > size:
                raise GpkgRowError(_TRUNCATED)
            pos += 8 * dims
            work += 1
            _check_work(work, max_work)
            continue
        if kind not in (2, 3, 4, 5, 6, 7):
            if kind in _CURVED_TYPES:
                raise GpkgRowError(
                    "Curved geometry is not supported; convert curved geometry "
                    "to straight lines first."
                )
            raise GpkgRowError(
                f"A geometry in this layer has an unsupported type ({kind})."
            )
        if pos + 4 > size:
            raise GpkgRowError(_TRUNCATED)
        (count,) = cast(tuple[int], struct.unpack_from(order + "I", blob, pos))
        pos += 4
        if kind == 2:
            if pos + 8 * dims * count > size:
                raise GpkgRowError(_TRUNCATED)
            pos += 8 * dims * count
            work += count
            _check_work(work, max_work)
        elif kind == 3:
            # Each ring needs at least its own 4-byte point count.
            if count * 4 > size - pos:
                raise GpkgRowError(_TRUNCATED)
            cheap = min(count, cheap_rings)
            cheap_rings -= cheap
            work += cheap + (count - cheap) * GEOMETRY_PART_COST
            _check_work(work, max_work)
            for _ in range(count):
                if pos + 4 > size:
                    raise GpkgRowError(_TRUNCATED)
                (ring_size,) = cast(
                    tuple[int], struct.unpack_from(order + "I", blob, pos)
                )
                pos += 4
                if pos + 8 * dims * ring_size > size:
                    raise GpkgRowError(_TRUNCATED)
                pos += 8 * dims * ring_size
                work += ring_size
                _check_work(work, max_work)
        else:
            # Multi-geometries and collections: each child needs at least a
            # byte-order byte and a type word.
            if count * 5 > size - pos:
                raise GpkgRowError(_TRUNCATED)
            if len(stack) >= max_depth:
                raise GpkgRowError("Geometry nesting in this layer is too deep.")
            cheap = min(count, cheap_parts)
            cheap_parts -= cheap
            work += cheap + (count - cheap) * GEOMETRY_PART_COST
            _check_work(work, max_work)
            stack.append(count)
    if pos != size:
        raise GpkgRowError("A geometry in this layer has trailing bytes.")
    return work


def _clamp_to_wgs84(geometry: BaseGeometry) -> BaseGeometry:
    """Snap rounding overshoots onto the WGS84 range and refuse anything further."""

    min_x, min_y, max_x, max_y = geometry.bounds
    if min_x >= -180 and min_y >= -90 and max_x <= 180 and max_y <= 90:
        return geometry
    longitude_limit = 180 + _WGS84_TOLERANCE
    latitude_limit = 90 + _WGS84_TOLERANCE
    if (
        min_x < -longitude_limit
        or max_x > longitude_limit
        or min_y < -latitude_limit
        or max_y > latitude_limit
    ):
        raise GpkgRowError(
            "A geometry in this layer has coordinates outside WGS84 "
            "longitude/latitude ranges."
        )
    return _transform_coordinates(geometry, _clip_to_wgs84)


def decode_gpkg_geometry(
    blob: bytes,
    *,
    transformer: Transformer | None,
    max_work: int = MAX_TOTAL_VERTICES,
) -> tuple[JsonObject | None, int]:
    """Decode one GeoPackage binary geometry to ``(GeoJSON geometry, work)``.

    The geometry is ``None`` when it is empty. Z and M are dropped, the
    geometry is reprojected to WGS84 when a transformer is given, and every
    resulting coordinate must be finite and inside the WGS84 range: pyproj
    returns ``inf`` for unprojectable points instead of raising, and
    ``shapely.to_geojson`` silently writes non-finite coordinates as ``null``.
    ``work`` is what ``scan_wkb`` counts, and passing ``max_work`` refuses the
    geometry before shapely sees it.
    """

    empty, wkb_offset = decode_gpkg_header(blob)
    if empty:
        return None, 0
    wkb = blob[wkb_offset:]
    work = scan_wkb(wkb, max_work=max_work)
    try:
        geometry = _force_2d(_from_wkb(wkb))
    except Exception as exc:
        raise GpkgRowError("A geometry in this layer could not be parsed.") from exc
    if geometry.is_empty:
        return None, work
    if transformer is not None:
        try:
            geometry = transform_geometry(transformer.transform, geometry)
        except Exception as exc:
            raise GpkgRowError(
                "A geometry in this layer could not be converted to WGS84."
            ) from exc
    coordinates = shapely.get_coordinates(geometry)
    if not all(math.isfinite(value) for value in coordinates.flat):
        raise GpkgRowError("A geometry in this layer has non-finite coordinates.")
    geometry = _clamp_to_wgs84(geometry)
    try:
        mapped = cast(JsonObject, json.loads(_to_geojson(geometry)))
    except Exception as exc:
        raise GpkgRowError(
            "A geometry in this layer could not be converted to GeoJSON."
        ) from exc
    return mapped, work


def resolve_layer_transformer(layer: GeoPackageLayer) -> Transformer | None:
    """Return the transformer to WGS84, or ``None`` when already EPSG:4326.

    The coordinate system comes from the layer's own metadata. A layer without
    a usable one is refused; one is never guessed.
    """

    try:
        crs = resolve_coordinate_system(
            layer.srs, from_authority=CRS.from_authority, from_wkt=CRS.from_wkt
        )
    except GeoPackageError as exc:
        raise GpkgRowError(str(exc)) from exc
    if crs.to_epsg() == 4326:
        return None
    try:
        return Transformer.from_crs(crs, CRS.from_epsg(4326), always_xy=True)
    except Exception as exc:
        raise GpkgRowError(
            "This layer's coordinate system could not be converted to WGS84."
        ) from exc


def convert_property_value(value: object, declared_type: str) -> object:
    """Convert one SQLite value into a JSON-safe property value.

    Declared ``BOOLEAN`` columns holding 0/1 become booleans, integers beyond
    JavaScript's safe integer range become strings, and non-finite floats and
    unexpected bytes become null. Values over the per-value byte cap never
    reach here: the connection's SQLite length limit refuses them on read.
    """

    if value is None or isinstance(value, bool):
        return value
    if isinstance(value, int):
        if declared_type.strip().upper() == "BOOLEAN" and value in (0, 1):
            return bool(value)
        if abs(value) > _MAX_SAFE_INTEGER:
            return str(value)
        return value
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, str):
        return value
    return None


def _feature_id(value: object) -> int | str | None:
    """A primary-key value usable as a GeoJSON feature id, else ``None``."""

    if not isinstance(value, int) or isinstance(value, bool):
        return None
    if abs(value) > _MAX_SAFE_INTEGER:
        return str(value)
    return value


def _add_property(
    properties: JsonObject, name: str, value: object, declared_type: str
) -> int:
    """Store one property and return the bytes it counts for."""

    converted = convert_property_value(value, declared_type)
    properties[name] = converted
    byte_size = len(name.encode("utf-8", "replace")) + _PROPERTY_OVERHEAD_BYTES
    if isinstance(converted, str):
        byte_size += len(converted.encode("utf-8", "replace"))
    return byte_size


@contextmanager
def _bounded_view_values(
    connection: sqlite3.Connection, layer: GeoPackageLayer, column_count: int
) -> Iterator[None]:
    """Stop a view's row from repeating a large value across many columns.

    A stored row is bounded by the connection's value limit, but a view can
    select or compute a value of that size once per column.
    """

    if not layer.is_view:
        yield
        return
    previous = connection.getlimit(sqlite3.SQLITE_LIMIT_LENGTH)
    limit = min(previous, MAX_VIEW_ROW_BYTES // column_count)
    connection.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, limit)
    try:
        yield
    except sqlite3.DataError as error:
        # An error sqlite3 raises itself, such as for a long statement, has no code.
        if getattr(error, "sqlite_errorcode", None) != sqlite3.SQLITE_TOOBIG:
            raise
        raise GpkgRowError(
            f'View "{_short_layer_name(layer.name)}" has a value too large to read '
            f"across {column_count} columns; select fewer columns in the view."
        ) from error
    finally:
        connection.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, previous)


def read_layer_features(
    connection: sqlite3.Connection,
    layer: GeoPackageLayer,
    *,
    max_features: int,
    transformer: Transformer | None,
    cancelled: Callable[[], bool],
    deadline: float,
) -> list[JsonObject]:
    """Read one layer's rows into GeoJSON feature dicts, under hard caps.

    Rows are pulled incrementally and every cap is enforced as the read
    proceeds: the feature limit, total geometry work, total property bytes, the
    deadline and cancellation. Exceeding the feature limit is an error naming
    the layer, never a silent truncation.

    An integer primary key becomes the feature id; any other key stays a
    property. Only columns declared ``BLOB`` are left out.
    """

    if len(layer.columns) >= GEOPACKAGE_MAX_COLUMNS:
        raise GpkgRowError(
            f'Layer "{_short_layer_name(layer.name)}" has too many columns to read.'
        )
    if layer.has_invalid_column_names:
        raise GpkgRowError(
            f'Layer "{_short_layer_name(layer.name)}" has a column whose name is '
            "empty or too long to read."
        )

    geometry_column = layer.geometry_column
    primary_key = layer.primary_key
    selected: list[tuple[str, str, str]] = []
    for name, declared_type in layer.columns:
        if name == geometry_column:
            selected.append((name, declared_type, "geometry"))
        elif name == primary_key and "INT" in declared_type.upper():
            selected.append((name, declared_type, "id"))
        elif "BLOB" in declared_type.upper():
            continue
        else:
            selected.append((name, declared_type, "property"))

    columns_sql = ", ".join(f"t.{quote_identifier(name)}" for name, _, _ in selected)
    sql = f"SELECT {columns_sql} FROM {quote_identifier(layer.name)} AS t"
    if primary_key is not None:
        sql += f" ORDER BY t.{quote_identifier(primary_key)}"
    sql += " LIMIT ?"

    layer_label = _short_layer_name(layer.name)
    features: list[JsonObject] = []
    total_work = 0
    total_property_bytes = 0
    with _bounded_view_values(connection, layer, len(selected)):
        cursor = connection.execute(sql, (max_features + 1,))
        for row_index, row in enumerate(cursor):
            if row_index >= max_features:
                raise GpkgRowError(
                    f'Layer "{layer_label}" has more than {max_features} features; '
                    "raise the feature limit to read them."
                )
            if time.monotonic() > deadline:
                raise GpkgRowError("Reading this layer took too long and was stopped.")
            if cancelled():
                raise GpkgRowError("Reading this layer was cancelled.")

            geometry_value: object = None
            feature_id: int | str | None = None
            properties: JsonObject = {}
            for (name, declared_type, role), value in zip(selected, row, strict=True):
                if role == "geometry":
                    geometry_value = value
                    continue
                if role == "id":
                    feature_id = _feature_id(value)
                    # A key declared INT can still hold text; keep what it holds.
                    if feature_id is not None or value is None:
                        continue
                total_property_bytes += _add_property(
                    properties, name, value, declared_type
                )
                if total_property_bytes > MAX_TOTAL_PROPERTY_BYTES:
                    raise GpkgRowError(
                        f'Layer "{layer_label}" has more than 64 MiB of '
                        "property data in total."
                    )

            geometry: JsonObject | None = None
            if geometry_value is not None:
                if not isinstance(geometry_value, bytes):
                    raise GpkgRowError(
                        f'Layer "{layer_label}" has a geometry that is not binary.'
                    )
                try:
                    geometry, work = decode_gpkg_geometry(
                        geometry_value,
                        transformer=transformer,
                        max_work=MAX_TOTAL_VERTICES - total_work,
                    )
                except _GeometryBudgetExceeded as error:
                    raise GpkgRowError(
                        f'Layer "{layer_label}" has more than '
                        f"{MAX_TOTAL_VERTICES:,} vertices, rings and parts in total."
                    ) from error
                except GpkgRowError as error:
                    which = f"in row {row_index + 1}"
                    if feature_id is not None:
                        which = f"with id {feature_id}"
                    raise GpkgRowError(
                        f'Feature {which} of layer "{layer_label}": {error}'
                    ) from error
                total_work += work

            feature: JsonObject = {
                "type": "Feature",
                "geometry": geometry,
                "properties": properties,
            }
            if feature_id is not None:
                feature["id"] = feature_id
            features.append(feature)
    return features


__all__ = [
    "GEOMETRY_PART_COST",
    "GPKG_READ_TIMEOUT_SECONDS",
    "MAX_TOTAL_PROPERTY_BYTES",
    "MAX_TOTAL_VERTICES",
    "MAX_VIEW_ROW_BYTES",
    "MAX_WKB_NESTING_DEPTH",
    "GpkgRowError",
    "convert_property_value",
    "decode_gpkg_geometry",
    "decode_gpkg_header",
    "read_layer_features",
    "resolve_layer_transformer",
    "scan_wkb",
]
