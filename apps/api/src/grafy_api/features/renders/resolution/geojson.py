"""Stored GeoJSON geometry conversion into geo drawing specifications."""

import json
from typing import cast

from grafy_api.features.renders.draw import geo as draw


def _coord(value: object) -> tuple[float, float] | None:
    if not isinstance(value, list):
        return None
    items = cast(list[object], value)
    if (
        len(items) >= 2
        and isinstance(items[0], (int, float))
        and not isinstance(items[0], bool)
        and isinstance(items[1], (int, float))
        and not isinstance(items[1], bool)
    ):
        return float(items[0]), float(items[1])
    return None


def _coord_list(value: object) -> list[tuple[float, float]]:
    if not isinstance(value, list):
        return []
    items = cast(list[object], value)
    return [pair for item in items if (pair := _coord(item)) is not None]


def _geometry_features(index: int, geometry: object) -> list[draw.GeoFeatureSpec]:
    """One GeoJSON geometry as draw specs; multi-geometries fan out per part."""
    if not isinstance(geometry, dict):
        return [draw.GeoFeatureSpec(index=index, kind="other", points=(), rings=())]
    typed = cast(dict[str, object], geometry)
    gtype = typed.get("type")
    coords = typed.get("coordinates")
    if gtype == "Point":
        pair = _coord(coords)
        return [draw.GeoFeatureSpec(index, "point", (pair,) if pair else (), ())]
    if gtype == "MultiPoint":
        points = _coord_list(coords)
        return [draw.GeoFeatureSpec(index, "point", (pair,), ()) for pair in points]
    if gtype == "LineString":
        return [draw.GeoFeatureSpec(index, "line", tuple(_coord_list(coords)), ())]
    if gtype == "MultiLineString" and isinstance(coords, list):
        parts = cast(list[object], coords)
        return [
            draw.GeoFeatureSpec(index, "line", tuple(_coord_list(part)), ())
            for part in parts
        ]
    if gtype == "Polygon" and isinstance(coords, list):
        rings = tuple(tuple(_coord_list(ring)) for ring in cast(list[object], coords))
        return [draw.GeoFeatureSpec(index, "polygon", (), rings)]
    if gtype == "MultiPolygon" and isinstance(coords, list):
        specs: list[draw.GeoFeatureSpec] = []
        for polygon in cast(list[object], coords):
            if isinstance(polygon, list):
                rings = tuple(
                    tuple(_coord_list(ring)) for ring in cast(list[object], polygon)
                )
                specs.append(draw.GeoFeatureSpec(index, "polygon", (), rings))
        return specs
    if gtype == "GeometryCollection" and isinstance(typed.get("geometries"), list):
        subs = cast(list[object], typed["geometries"])
        specs = []
        for sub in subs:
            specs.extend(_geometry_features(index, sub))
        return specs
    return [draw.GeoFeatureSpec(index=index, kind="other", points=(), rings=())]


def parse_geojson_features(payload: bytes) -> list[draw.GeoFeatureSpec]:
    """Stored GeoJSON into draw specs; ``__grafy_feature_index`` names a feature."""
    try:
        document = cast(object, json.loads(payload.decode("utf-8")))
    except Exception:
        return []
    features = (
        cast(dict[str, object], document).get("features")
        if isinstance(document, dict)
        else None
    )
    if not isinstance(features, list):
        return []
    raw_features = cast(list[object], features)
    specs: list[draw.GeoFeatureSpec] = []
    for fallback_index, feature in enumerate(raw_features):
        if not isinstance(feature, dict):
            continue
        typed_feature = cast(dict[str, object], feature)
        properties = typed_feature.get("properties")
        raw_index = (
            cast(dict[str, object], properties).get("__grafy_feature_index")
            if isinstance(properties, dict)
            else None
        )
        index = (
            raw_index
            if isinstance(raw_index, int) and not isinstance(raw_index, bool)
            else fallback_index
        )
        specs.extend(_geometry_features(index, typed_feature.get("geometry")))
    return specs
