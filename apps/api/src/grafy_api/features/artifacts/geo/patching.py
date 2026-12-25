"""Apply feature operations to a GeoJSON feature collection.

Every index in an operation addresses the base collection, so operations never see
each other's results and their order only matters for ``add``. All of them are
checked before any is applied.

Survivors keep the base order. Added features go to the end, in operation order.
"""

import math
from collections import Counter
from collections.abc import Sequence
from copy import deepcopy
from dataclasses import dataclass
from typing import Final, Literal, cast

from grafy_core.artifacts import JsonObject

from grafy_api.features.artifacts.errors import InvalidGeoPatchError
from grafy_api.features.artifacts.geo.patch_contracts import (
    AddFeatureOp,
    DeleteFeatureOp,
    GeoPatchOp,
    MovePointOp,
    SetGeometryOp,
    SetPropertiesOp,
)

type _Aspect = Literal["whole", "shape", "properties"]

# What an operation takes over on a base feature. Two operations on one feature are
# allowed only when one takes its shape and the other its properties.
_ASPECTS: Final[dict[str, _Aspect]] = {
    "delete": "whole",
    "move_point": "shape",
    "set_geometry": "shape",
    "set_properties": "properties",
}

_MAX_GEOMETRY_COLLECTION_DEPTH: Final = 8
# The fewest positions a line and a closed polygon ring hold (RFC 7946).
_MIN_LINE_POSITIONS: Final = 2
_MIN_RING_POSITIONS: Final = 4


@dataclass(frozen=True, slots=True)
class GeoPatchOutcome:
    """What a patch produced. Survivors keep the base order."""

    features: list[JsonObject]
    added_indices: list[int]
    modified_indices: list[int]
    deleted_base_indices: list[int]
    op_counts: dict[str, int]
    total_features: int


def apply_geo_patch(
    features: Sequence[JsonObject], ops: Sequence[GeoPatchOp]
) -> GeoPatchOutcome:
    """Return a patched copy of ``features`` and where its features went.

    The base sequence is never mutated. Every operation is checked before any is
    applied, so a rejected patch leaves no partial result behind.
    """
    _check_ops(ops, len(features))
    return _apply(features, ops)


def _base_index(op: GeoPatchOp) -> int | None:
    if isinstance(op, AddFeatureOp):
        return None
    return op.index


def _check_ops(ops: Sequence[GeoPatchOp], feature_count: int) -> None:
    claims: dict[int, dict[_Aspect, int]] = {}
    for position, op in enumerate(ops):
        index = _base_index(op)
        if index is None:
            continue
        if index >= feature_count:
            raise InvalidGeoPatchError(
                f"ops[{position}] ({op.op}): there is no feature {index}; "
                f"the artifact has {feature_count} features"
            )
        aspect = _ASPECTS[op.op]
        claimed = claims.setdefault(index, {})
        for other, first in claimed.items():
            if aspect == other or "whole" in (aspect, other):
                raise InvalidGeoPatchError(
                    f"ops[{position}] ({op.op}) conflicts with ops[{first}] "
                    f"({ops[first].op}) on feature {index}"
                )
        claimed[aspect] = position


def _apply(base: Sequence[JsonObject], ops: Sequence[GeoPatchOp]) -> GeoPatchOutcome:
    edited: list[JsonObject] = [deepcopy(feature) for feature in base]
    modified_base: set[int] = set()
    deleted: set[int] = set()
    added: list[JsonObject] = []

    for position, op in enumerate(ops):
        try:
            match op:
                case DeleteFeatureOp():
                    deleted.add(op.index)
                case MovePointOp():
                    edited[op.index] = _moved_point(edited[op.index], op, position)
                    modified_base.add(op.index)
                case SetGeometryOp():
                    edited[op.index] = _with_geometry(edited[op.index], op, position)
                    modified_base.add(op.index)
                case SetPropertiesOp():
                    edited[op.index] = _with_properties(edited[op.index], op)
                    modified_base.add(op.index)
                case AddFeatureOp():
                    added.append(_new_feature(op, position))
        except InvalidGeoPatchError:
            raise
        except Exception as exc:
            raise InvalidGeoPatchError(f"ops[{position}] ({op.op}): {exc}") from exc

    features: list[JsonObject] = []
    added_indices: list[int] = []
    modified_indices: list[int] = []
    for index, feature in enumerate(edited):
        if index in deleted:
            continue
        new_index = len(features)
        features.append(feature)
        if index in modified_base:
            modified_indices.append(new_index)
    added_indices.extend(range(len(features), len(features) + len(added)))
    features.extend(added)

    return GeoPatchOutcome(
        features=features,
        added_indices=added_indices,
        modified_indices=modified_indices,
        deleted_base_indices=sorted(deleted),
        op_counts=dict(Counter(op.op for op in ops)),
        total_features=len(features),
    )


def _moved_point(feature: JsonObject, op: MovePointOp, position: int) -> JsonObject:
    geometry = feature.get("geometry")
    if not isinstance(geometry, dict):
        raise InvalidGeoPatchError(
            f"ops[{position}] (move_point): feature {op.index} has no Point geometry"
        )
    typed_geometry = cast(JsonObject, geometry)
    if typed_geometry.get("type") != "Point":
        raise InvalidGeoPatchError(
            f"ops[{position}] (move_point): feature {op.index} geometry is "
            f"{typed_geometry.get('type')!r}, not 'Point'"
        )
    coordinates = typed_geometry.get("coordinates")
    if not isinstance(coordinates, list):
        raise InvalidGeoPatchError(
            f"ops[{position}] (move_point): feature {op.index} Point geometry "
            "requires a coordinates array"
        )
    coordinate_list = cast(list[object], coordinates)
    if len(coordinate_list) < 2:
        raise InvalidGeoPatchError(
            f"ops[{position}] (move_point): feature {op.index} Point geometry "
            "requires at least two coordinates"
        )
    moved = deepcopy(feature)
    moved_geometry = cast(JsonObject, moved["geometry"])
    old_coordinates = cast(list[object], moved_geometry["coordinates"])
    moved_geometry["coordinates"] = [op.lon, op.lat, *old_coordinates[2:]]
    moved_geometry.pop("bbox", None)
    moved.pop("bbox", None)
    return moved


def _with_geometry(feature: JsonObject, op: SetGeometryOp, position: int) -> JsonObject:
    geometry = (
        None
        if op.geometry is None
        else _rebuilt_geometry(
            op.geometry, f"ops[{position}] ({op.op}) on feature {op.index}"
        )
    )
    updated = deepcopy(feature)
    updated["geometry"] = geometry
    updated.pop("bbox", None)
    return updated


def _with_properties(feature: JsonObject, op: SetPropertiesOp) -> JsonObject:
    updated = deepcopy(feature)
    raw = updated.get("properties")
    properties: dict[str, object] = (
        dict(cast(dict[str, object], raw)) if isinstance(raw, dict) else {}
    )
    properties.update(op.properties)
    for key in op.remove:
        properties.pop(key, None)
    updated["properties"] = properties
    return updated


def _new_feature(op: AddFeatureOp, position: int) -> JsonObject:
    geometry = (
        None
        if op.geometry is None
        else _rebuilt_geometry(op.geometry, f"ops[{position}] ({op.op})")
    )
    feature: JsonObject = {
        "type": "Feature",
        "geometry": geometry,
        "properties": dict(op.properties),
    }
    if op.id is not None:
        feature["id"] = op.id
    return feature


def _rebuilt_geometry(geometry: JsonObject, label: str, depth: int = 0) -> JsonObject:
    """A fresh geometry holding only what GeoJSON defines for its type.

    Other members a caller sent, ``bbox`` included, are dropped, so nothing
    unchecked is stored. WGS84 bounds are verified later by
    ``GeoFeatureCollection.from_features``.
    """
    if depth > _MAX_GEOMETRY_COLLECTION_DEPTH:
        raise InvalidGeoPatchError(f"{label}: geometry nesting is too deep")
    geometry_type = geometry.get("type")
    if geometry_type == "GeometryCollection":
        geometries = geometry.get("geometries")
        if not isinstance(geometries, list):
            raise InvalidGeoPatchError(
                f"{label}: GeometryCollection requires a geometries array"
            )
        children: list[JsonObject] = []
        for child in cast(list[object], geometries):
            if not isinstance(child, dict):
                raise InvalidGeoPatchError(
                    f"{label}: GeometryCollection contains a non-object geometry"
                )
            children.append(
                _rebuilt_geometry(cast(JsonObject, child), label, depth + 1)
            )
        return cast(JsonObject, {"type": "GeometryCollection", "geometries": children})

    coordinates = geometry.get("coordinates")
    rebuilt: list[object]
    match geometry_type:
        case "Point":
            rebuilt = _position(coordinates, label)
        case "MultiPoint":
            rebuilt = [_position(item, label) for item in _array(coordinates, label)]
        case "LineString":
            rebuilt = _line(coordinates, label)
        case "MultiLineString":
            rebuilt = [_line(item, label) for item in _array(coordinates, label)]
        case "Polygon":
            rebuilt = _polygon(coordinates, label)
        case "MultiPolygon":
            rebuilt = [_polygon(item, label) for item in _array(coordinates, label)]
        case _:
            raise InvalidGeoPatchError(
                f"{label}: unsupported geometry type {geometry_type!r}"
            )
    return cast(JsonObject, {"type": geometry_type, "coordinates": rebuilt})


def _array(value: object, label: str) -> list[object]:
    if not isinstance(value, list):
        raise InvalidGeoPatchError(f"{label}: geometry requires a coordinates array")
    items = cast(list[object], value)
    if not items:
        raise InvalidGeoPatchError(f"{label}: empty coordinate array")
    return items


def _line(value: object, label: str) -> list[object]:
    line: list[object] = [_position(item, label) for item in _array(value, label)]
    if len(line) < _MIN_LINE_POSITIONS:
        raise InvalidGeoPatchError(
            f"{label}: a line needs at least {_MIN_LINE_POSITIONS} positions"
        )
    return line


def _polygon(value: object, label: str) -> list[object]:
    return [_ring(item, label) for item in _array(value, label)]


def _ring(value: object, label: str) -> list[object]:
    ring: list[object] = [_position(item, label) for item in _array(value, label)]
    if len(ring) < _MIN_RING_POSITIONS or ring[0] != ring[-1]:
        raise InvalidGeoPatchError(
            f"{label}: a polygon ring needs at least {_MIN_RING_POSITIONS} positions "
            "and must end where it starts"
        )
    return ring


def _position(value: object, label: str) -> list[object]:
    if not isinstance(value, list):
        raise InvalidGeoPatchError(f"{label}: a position needs at least two numbers")
    coordinates = cast(list[object], value)
    if len(coordinates) < 2:
        raise InvalidGeoPatchError(f"{label}: a position needs at least two numbers")
    for coordinate in coordinates:
        if isinstance(coordinate, bool) or not isinstance(coordinate, (int, float)):
            raise InvalidGeoPatchError(
                f"{label}: position values must be numbers, not booleans"
            )
        if not math.isfinite(float(coordinate)):
            raise InvalidGeoPatchError(f"{label}: position values must be finite")
    return list(coordinates)


__all__ = ["GeoPatchOutcome", "apply_geo_patch"]
