"""Unit tests for the pure geo feature patching engine."""

from typing import cast

import pytest
from grafy_core.artifacts import JsonObject
from grafy_core.spatial.contracts import GeoFeatureCollection

from grafy_api.features.artifacts.errors import InvalidGeoPatchError
from grafy_api.features.artifacts.geo.patch_contracts import (
    AddFeatureOp,
    DeleteFeatureOp,
    GeoPatchOp,
    MovePointOp,
    SetGeometryOp,
    SetPropertiesOp,
)
from grafy_api.features.artifacts.geo.patching import apply_geo_patch


def _point(lon: float, lat: float, *, z: float | None = None) -> JsonObject:
    coordinates: list[object] = [lon, lat]
    if z is not None:
        coordinates.append(z)
    return cast(
        JsonObject,
        {
            "type": "Feature",
            "properties": {"name": f"point-{lon}-{lat}"},
            "geometry": {"type": "Point", "coordinates": coordinates},
        },
    )


def _polygon() -> JsonObject:
    return cast(
        JsonObject,
        {
            "type": "Feature",
            "properties": {"name": "area"},
            "geometry": {
                "type": "Polygon",
                "coordinates": [[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 0.0]]],
            },
        },
    )


def _three_points() -> list[JsonObject]:
    return [_point(1.0, 1.0), _point(2.0, 2.0), _point(3.0, 3.0)]


def test_delete_removes_a_feature_and_keeps_base_order() -> None:
    base = _three_points()

    outcome = apply_geo_patch(base, [DeleteFeatureOp(op="delete", index=1)])

    assert len(outcome.features) == 2
    assert outcome.features[0]["geometry"] == base[0]["geometry"]
    assert outcome.features[1]["geometry"] == base[2]["geometry"]
    assert outcome.deleted_base_indices == [1]
    assert outcome.modified_indices == []
    assert outcome.added_indices == []
    assert outcome.op_counts == {"delete": 1}
    assert outcome.total_features == 2
    # The base is never mutated.
    assert len(base) == 3


def test_move_point_preserves_z_and_drops_stale_bbox() -> None:
    base = [
        cast(
            JsonObject,
            {
                "type": "Feature",
                "bbox": [1.0, 1.0, 1.0, 1.0],
                "properties": {},
                "geometry": {
                    "type": "Point",
                    "bbox": [1.0, 1.0, 1.0, 1.0],
                    "coordinates": [1.0, 2.0, 99.0],
                },
            },
        )
    ]

    outcome = apply_geo_patch(
        base, [MovePointOp(op="move_point", index=0, lon=10.0, lat=20.0)]
    )

    geometry = outcome.features[0]["geometry"]
    assert isinstance(geometry, dict)
    assert geometry["coordinates"] == [10.0, 20.0, 99.0]
    assert "bbox" not in geometry
    assert "bbox" not in outcome.features[0]
    assert outcome.modified_indices == [0]
    # The base is never mutated.
    base_geometry = base[0]["geometry"]
    assert isinstance(base_geometry, dict)
    assert base_geometry["coordinates"] == [1.0, 2.0, 99.0]
    assert "bbox" in base_geometry


def test_move_point_on_a_polygon_is_refused() -> None:
    with pytest.raises(InvalidGeoPatchError, match="not 'Point'"):
        apply_geo_patch(
            [_polygon()],
            [MovePointOp(op="move_point", index=0, lon=10.0, lat=20.0)],
        )


def test_move_point_on_a_null_geometry_is_refused() -> None:
    feature = cast(
        JsonObject,
        {"type": "Feature", "properties": {}, "geometry": None},
    )

    with pytest.raises(InvalidGeoPatchError, match="no Point geometry"):
        apply_geo_patch(
            [feature],
            [MovePointOp(op="move_point", index=0, lon=10.0, lat=20.0)],
        )


def test_set_properties_merges_sets_null_and_removes_keys() -> None:
    base = [
        cast(
            JsonObject,
            {
                "type": "Feature",
                "properties": {"a": 1, "b": "keep", "c": "remove-me"},
                "geometry": None,
            },
        )
    ]

    outcome = apply_geo_patch(
        base,
        [
            SetPropertiesOp(
                op="set_properties",
                index=0,
                properties={"a": 99, "d": None},
                remove=["c", "missing-key"],
            )
        ],
    )

    properties = outcome.features[0]["properties"]
    assert isinstance(properties, dict)
    assert properties == {"a": 99, "b": "keep", "d": None}
    assert outcome.modified_indices == [0]


def test_set_geometry_replaces_and_drops_stale_bbox() -> None:
    base = [
        cast(
            JsonObject,
            {
                "type": "Feature",
                "bbox": [0.0, 0.0, 1.0, 1.0],
                "properties": {"name": "area"},
                "geometry": {
                    "type": "Polygon",
                    "bbox": [0.0, 0.0, 1.0, 1.0],
                    "coordinates": [[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 0.0]]],
                },
            },
        )
    ]
    new_geometry = cast(JsonObject, {"type": "Point", "coordinates": [5.0, 5.0]})

    outcome = apply_geo_patch(
        base, [SetGeometryOp(op="set_geometry", index=0, geometry=new_geometry)]
    )

    geometry = outcome.features[0]["geometry"]
    assert isinstance(geometry, dict)
    assert geometry["type"] == "Point"
    assert geometry["coordinates"] == [5.0, 5.0]
    assert "bbox" not in geometry
    assert "bbox" not in outcome.features[0]
    assert outcome.modified_indices == [0]


def test_set_geometry_to_null_clears_the_geometry() -> None:
    outcome = apply_geo_patch(
        [_point(1.0, 1.0)],
        [SetGeometryOp(op="set_geometry", index=0, geometry=None)],
    )

    assert outcome.features[0]["geometry"] is None
    assert outcome.modified_indices == [0]


@pytest.mark.parametrize(
    "geometry",
    [
        pytest.param(
            cast(JsonObject, {"type": "Point", "coordinates": [1.0]}),
            id="point-one-coordinate",
        ),
        pytest.param(
            cast(JsonObject, {"type": "Point", "coordinates": [True, 1.0]}),
            id="point-bool-coordinate",
        ),
        pytest.param(
            cast(JsonObject, {"type": "Point", "coordinates": [float("inf"), 1.0]}),
            id="point-infinite",
        ),
        pytest.param(
            cast(JsonObject, {"type": "LineString", "coordinates": [1.0, 2.0]}),
            id="linestring-flat",
        ),
        pytest.param(
            cast(
                JsonObject,
                {"type": "Polygon", "coordinates": [[0.0, 0.0], [1.0, 1.0]]},
            ),
            id="polygon-too-shallow",
        ),
        pytest.param(
            cast(JsonObject, {"type": "Unknown", "coordinates": []}),
            id="unknown-type",
        ),
        pytest.param(
            cast(JsonObject, {"type": "GeometryCollection", "geometries": "notalist"}),
            id="collection-not-list",
        ),
    ],
)
def test_set_geometry_with_malformed_nesting_is_refused(
    geometry: JsonObject,
) -> None:
    with pytest.raises(InvalidGeoPatchError):
        apply_geo_patch(
            [_point(1.0, 1.0)],
            [SetGeometryOp(op="set_geometry", index=0, geometry=geometry)],
        )


def test_add_appends_a_feature_with_id_and_properties() -> None:
    base = _three_points()

    outcome = apply_geo_patch(
        base,
        [
            AddFeatureOp(
                op="add",
                id="new-feature",
                geometry=cast(JsonObject, {"type": "Point", "coordinates": [9.0, 9.0]}),
                properties={"name": "added"},
            )
        ],
    )

    assert len(outcome.features) == 4
    added = outcome.features[3]
    assert added["type"] == "Feature"
    assert added["id"] == "new-feature"
    assert added["properties"] == {"name": "added"}
    assert added["geometry"] == {"type": "Point", "coordinates": [9.0, 9.0]}
    assert outcome.added_indices == [3]
    assert outcome.op_counts == {"add": 1}
    assert outcome.total_features == 4


def test_add_without_id_or_geometry() -> None:
    outcome = apply_geo_patch(
        [],
        [AddFeatureOp(op="add", geometry=None)],
    )

    assert len(outcome.features) == 1
    added = outcome.features[0]
    assert added["type"] == "Feature"
    assert "id" not in added
    assert added["geometry"] is None
    assert added["properties"] == {}
    assert outcome.added_indices == [0]


def test_add_with_int_id() -> None:
    outcome = apply_geo_patch(
        [],
        [
            AddFeatureOp(
                op="add",
                id=42,
                geometry=cast(JsonObject, {"type": "Point", "coordinates": [1.0, 2.0]}),
            )
        ],
    )

    assert outcome.features[0]["id"] == 42


@pytest.mark.parametrize(
    "ops",
    [
        pytest.param(
            [
                DeleteFeatureOp(op="delete", index=0),
                DeleteFeatureOp(op="delete", index=0),
            ],
            id="delete-twice",
        ),
        pytest.param(
            [
                DeleteFeatureOp(op="delete", index=0),
                MovePointOp(op="move_point", index=0, lon=1.0, lat=1.0),
            ],
            id="delete-move",
        ),
        pytest.param(
            [
                DeleteFeatureOp(op="delete", index=0),
                SetPropertiesOp(op="set_properties", index=0, properties={"a": 1}),
            ],
            id="delete-props",
        ),
        pytest.param(
            [
                MovePointOp(op="move_point", index=0, lon=1.0, lat=1.0),
                SetGeometryOp(
                    op="set_geometry",
                    index=0,
                    geometry=cast(
                        JsonObject, {"type": "Point", "coordinates": [2.0, 2.0]}
                    ),
                ),
            ],
            id="move-setgeometry",
        ),
        pytest.param(
            [
                MovePointOp(op="move_point", index=0, lon=1.0, lat=1.0),
                MovePointOp(op="move_point", index=0, lon=2.0, lat=2.0),
            ],
            id="move-twice",
        ),
        pytest.param(
            [
                SetPropertiesOp(op="set_properties", index=0, properties={"a": 1}),
                SetPropertiesOp(op="set_properties", index=0, properties={"b": 2}),
            ],
            id="props-twice",
        ),
        pytest.param(
            [
                SetGeometryOp(
                    op="set_geometry",
                    index=0,
                    geometry=cast(
                        JsonObject, {"type": "Point", "coordinates": [1.0, 1.0]}
                    ),
                ),
                SetGeometryOp(
                    op="set_geometry",
                    index=0,
                    geometry=cast(
                        JsonObject, {"type": "Point", "coordinates": [2.0, 2.0]}
                    ),
                ),
            ],
            id="setgeometry-twice",
        ),
    ],
)
def test_conflicting_operations_on_one_feature_are_refused(
    ops: list[GeoPatchOp],
) -> None:
    with pytest.raises(InvalidGeoPatchError, match=r"ops\[1\].*conflicts with"):
        apply_geo_patch(_three_points(), ops)


@pytest.mark.parametrize(
    "op",
    [
        DeleteFeatureOp(op="delete", index=5),
        MovePointOp(op="move_point", index=5, lon=1.0, lat=1.0),
        SetPropertiesOp(op="set_properties", index=5, properties={"a": 1}),
        SetGeometryOp(op="set_geometry", index=5, geometry=None),
    ],
)
def test_an_index_past_the_base_is_refused(op: GeoPatchOp) -> None:
    with pytest.raises(InvalidGeoPatchError, match="there is no feature 5"):
        apply_geo_patch(_three_points(), [op])


def test_move_point_and_set_properties_combine_on_one_feature() -> None:
    base = _three_points()

    outcome = apply_geo_patch(
        base,
        [
            MovePointOp(op="move_point", index=0, lon=10.0, lat=20.0),
            SetPropertiesOp(op="set_properties", index=0, properties={"name": "moved"}),
        ],
    )

    feature = outcome.features[0]
    geometry = feature["geometry"]
    assert isinstance(geometry, dict)
    assert geometry["coordinates"] == [10.0, 20.0]
    assert feature["properties"] == {"name": "moved"}
    assert outcome.modified_indices == [0]
    assert outcome.op_counts == {"move_point": 1, "set_properties": 1}


def test_set_geometry_and_set_properties_combine_on_one_feature() -> None:
    base = _three_points()

    outcome = apply_geo_patch(
        base,
        [
            SetGeometryOp(
                op="set_geometry",
                index=0,
                geometry=cast(JsonObject, {"type": "Point", "coordinates": [7.0, 8.0]}),
            ),
            SetPropertiesOp(
                op="set_properties", index=0, properties={"name": "changed"}
            ),
        ],
    )

    feature = outcome.features[0]
    geometry = feature["geometry"]
    assert isinstance(geometry, dict)
    assert geometry["coordinates"] == [7.0, 8.0]
    assert feature["properties"] == {"name": "changed"}
    assert outcome.modified_indices == [0]


def test_mixed_operations_keep_base_order_and_map_indices() -> None:
    base = [_point(float(i), float(i)) for i in range(5)]

    outcome = apply_geo_patch(
        base,
        [
            AddFeatureOp(
                op="add",
                geometry=cast(
                    JsonObject, {"type": "Point", "coordinates": [100.0, 100.0]}
                ),
            ),
            DeleteFeatureOp(op="delete", index=0),
            MovePointOp(op="move_point", index=2, lon=50.0, lat=50.0),
            DeleteFeatureOp(op="delete", index=4),
            AddFeatureOp(
                op="add",
                geometry=cast(
                    JsonObject, {"type": "Point", "coordinates": [200.0, 200.0]}
                ),
            ),
        ],
    )

    # Survivors: base 1, 2 (moved), 3, then the two added features.
    assert len(outcome.features) == 5
    assert outcome.deleted_base_indices == [0, 4]
    assert outcome.modified_indices == [1]
    assert outcome.added_indices == [3, 4]
    assert outcome.op_counts == {"add": 2, "delete": 2, "move_point": 1}
    assert outcome.total_features == 5


def test_bounds_are_recomputed_by_feature_collection_validation() -> None:
    base = [_point(1.0, 1.0), _point(5.0, 5.0)]

    outcome = apply_geo_patch(
        base,
        [
            MovePointOp(op="move_point", index=0, lon=-10.0, lat=-20.0),
            AddFeatureOp(
                op="add",
                geometry=cast(
                    JsonObject, {"type": "Point", "coordinates": [30.0, 40.0]}
                ),
            ),
        ],
    )

    collection = GeoFeatureCollection.from_features(outcome.features, "test-source")

    assert collection.bounds == (-10.0, -20.0, 30.0, 40.0)


def test_out_of_range_wgs84_coordinates_fail_collection_validation() -> None:
    base = [_point(1.0, 1.0)]

    outcome = apply_geo_patch(
        base,
        [
            AddFeatureOp(
                op="add",
                geometry=cast(
                    JsonObject, {"type": "Point", "coordinates": [200.0, 0.0]}
                ),
            )
        ],
    )

    with pytest.raises(ValueError, match="outside WGS84"):
        GeoFeatureCollection.from_features(outcome.features, "test-source")


@pytest.mark.parametrize("op_name", ["add", "set_geometry"])
def test_only_geojson_members_of_a_geometry_are_stored(op_name: str) -> None:
    deep: object = "bottom"
    for _ in range(100):
        deep = {"foo": deep}
    geometry = cast(
        JsonObject,
        {
            "type": "GeometryCollection",
            "bbox": [0.0, 0.0, 9.0, 9.0],
            "foo": float("nan"),
            "geometries": [
                {
                    "type": "Point",
                    "coordinates": [1.0, 2.0, 3.0],
                    "bbox": [0.0, 0.0, 9.0, 9.0],
                    "foo": deep,
                    "bar": "\ud800",
                }
            ],
        },
    )
    op: GeoPatchOp = (
        AddFeatureOp(op="add", geometry=geometry)
        if op_name == "add"
        else SetGeometryOp(op="set_geometry", index=0, geometry=geometry)
    )

    outcome = apply_geo_patch([_point(0.0, 0.0)], [op])

    assert outcome.features[-1]["geometry"] == {
        "type": "GeometryCollection",
        "geometries": [{"type": "Point", "coordinates": [1.0, 2.0, 3.0]}],
    }


@pytest.mark.parametrize(
    ("geometry_type", "coordinates", "detail"),
    [
        pytest.param("LineString", [[0, 0]], "a line needs", id="one-point-line"),
        pytest.param(
            "MultiLineString",
            [[[0, 0], [1, 1]], [[2, 2]]],
            "a line needs",
            id="one-point-part",
        ),
        pytest.param(
            "Polygon",
            [[[0, 0], [1, 0], [0, 0]]],
            "polygon ring",
            id="three-position-ring",
        ),
        pytest.param(
            "Polygon",
            [[[0, 0], [1, 0], [1, 1], [0, 1]]],
            "polygon ring",
            id="unclosed-ring",
        ),
        pytest.param(
            "MultiPolygon",
            [[[[0, 0], [1, 0], [1, 1], [0, 0]], [[0, 0], [1, 0], [1, 1], [0, 1]]]],
            "polygon ring",
            id="unclosed-hole",
        ),
        pytest.param("Point", [True, 1], "not booleans", id="boolean"),
        pytest.param("Point", [float("inf"), 1], "finite", id="infinite"),
    ],
)
def test_a_geometry_geojson_does_not_allow_is_refused(
    geometry_type: str, coordinates: list[object], detail: str
) -> None:
    geometry = cast(JsonObject, {"type": geometry_type, "coordinates": coordinates})

    with pytest.raises(InvalidGeoPatchError, match=detail):
        apply_geo_patch([], [AddFeatureOp(op="add", geometry=geometry)])
