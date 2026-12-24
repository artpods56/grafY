from typing import Literal
from uuid import UUID

import pytest
from grafy_core.artifacts.lineage import PortExplicitLineage
from grafy_core.contracts.table import Table, TableColumn
from grafy_core.nodes import NodeExecutionContext, UserFacingNodeError
from grafy_core.plugins import NodeCachePolicy
from grafy_core.spatial.contracts import GeoFeatureCollection
from grafy_plugin_gis.join.spatial_join import (
    SpatialJoinConfig,
    SpatialJoinInput,
    SpatialJoinNode,
)
from grafy_plugin_gis.plugin import GIS
from pydantic import ValidationError

_COLUMNS = [TableColumn(id=k, title=k) for k in ("longitude", "latitude")]


async def test_all_nearby_rows_keep_distance_order_ties_and_both_sources() -> None:
    context = NodeExecutionContext(workspace_id=UUID(int=1))
    inputs = SpatialJoinInput(
        reference=Table(
            columns=[TableColumn(id=k, title=k) for k in ("lon", "lat", "distance_km")],
            rows=[{"lon": "179.99", "lat": 0, "distance_km": 11}],
        ),
        candidates=Table(
            columns=_COLUMNS,
            rows=[
                {"longitude": -179.99, "latitude": 0},
                {"longitude": 12, "latitude": 0},
                {"longitude": 179.99, "latitude": 0},
                {"longitude": -179.99, "latitude": 0},
                {"longitude": None, "latitude": 0},
            ],
        ),
    )
    config = SpatialJoinConfig(reference_lon="lon", reference_lat="lat", radius_km=3)

    result = await SpatialJoinNode().run(context, config, inputs)

    distances = [r["join_distance_km"] for r in result.joined.rows]
    assert len(distances) == 3
    assert distances[0] == 0
    assert isinstance(distances[1], float)
    assert 2.22638 < distances[1] < 2.22640
    assert distances[1] == distances[2]
    assert result.joined.rows[1]["candidate_longitude"] == -179.99
    assert result.joined.rows[1]["distance_km"] == 11
    assert context.output_lineage["joined"].mappings == (
        PortExplicitLineage(
            input_port="reference",
            item_kind="row",
            role="reference",
            pairs=((0, 0), (1, 0), (2, 0)),
        ),
        PortExplicitLineage(
            input_port="candidates",
            item_kind="row",
            role="candidate",
            pairs=((0, 2), (1, 0), (2, 3)),
        ),
    )


@pytest.mark.parametrize("keep", [True, False])
async def test_unmatched_and_missing_reference_points(keep: bool) -> None:
    context = NodeExecutionContext(workspace_id=UUID(int=1))
    inputs = SpatialJoinInput(
        reference=Table(
            columns=_COLUMNS,
            rows=[{"longitude": 0, "latitude": 0}, {"longitude": 1, "latitude": None}],
        ),
        candidates=Table(columns=_COLUMNS, rows=[{"longitude": 0, "latitude": 2}]),
    )
    config = SpatialJoinConfig(include_unmatched=keep)

    result = await SpatialJoinNode().run(context, config, inputs)

    assert len(result.joined.rows) == (2 if keep else 0)
    for row in result.joined.rows:
        assert row["join_distance_km"] is None
        assert row["candidate_latitude"] is None


@pytest.mark.parametrize("value", [91, "nan", True, "unknown"])
async def test_invalid_candidate_coordinates_identify_row(
    value: int | str | bool,
) -> None:
    context = NodeExecutionContext(workspace_id=UUID(int=1))
    inputs = SpatialJoinInput(
        reference=Table(columns=_COLUMNS, rows=[]),
        candidates=Table(columns=_COLUMNS, rows=[{"longitude": 0, "latitude": value}]),
    )

    with pytest.raises(UserFacingNodeError, match="candidates row 1, latitude"):
        await SpatialJoinNode().run(context, SpatialJoinConfig(), inputs)


async def test_near_pole_distant_longitudes_can_still_match() -> None:
    context = NodeExecutionContext(workspace_id=UUID(int=1))
    inputs = SpatialJoinInput(
        reference=Table(columns=_COLUMNS, rows=[{"longitude": 0, "latitude": 89.99}]),
        candidates=Table(
            columns=_COLUMNS, rows=[{"longitude": 180, "latitude": 89.99}]
        ),
    )
    config = SpatialJoinConfig(
        radius_km=3, candidate_prefix="map_", distance_column="km"
    )

    result = await SpatialJoinNode().run(context, config, inputs)

    assert result.joined.rows[0]["map_longitude"] == 180
    distance = result.joined.rows[0]["km"]
    assert isinstance(distance, float)
    assert 2.23 < distance < 2.24


async def test_conflicting_output_column_requires_a_different_prefix() -> None:
    context = NodeExecutionContext(workspace_id=UUID(int=1))
    inputs = SpatialJoinInput(
        reference=Table(
            columns=[*_COLUMNS, TableColumn(id="candidate_latitude", title="Existing")],
            rows=[],
        ),
        candidates=Table(columns=_COLUMNS, rows=[]),
    )

    with pytest.raises(UserFacingNodeError, match="candidate_latitude"):
        await SpatialJoinNode().run(context, SpatialJoinConfig(), inputs)


async def test_shared_boundary_keeps_both_polygons_in_input_order_with_lineage() -> (
    None
):
    context = NodeExecutionContext(workspace_id=UUID(int=1))
    inputs = SpatialJoinInput(
        reference=Table(columns=_COLUMNS, rows=[{"longitude": 1, "latitude": 0.5}]),
        candidates=Table(
            columns=[TableColumn(id="area", title="Area")],
            rows=[
                {"area": None},
                {"area": "POLYGON ((1 0,2 0,2 1,1 1,1 0))"},
                {"area": "MULTIPOLYGON (((0 0,1 0,1 1,0 1,0 0)))"},
            ],
        ),
    )
    config = SpatialJoinConfig(mode="point_in_polygon", polygon_column="area")

    result = await SpatialJoinNode().run(context, config, inputs)

    assert isinstance(inputs.candidates, Table)
    assert [r["candidate_area"] for r in result.joined.rows] == [
        r["area"] for r in inputs.candidates.rows[1:]
    ]
    assert "join_distance_km" not in result.joined.rows[0]
    assert context.output_lineage["joined"].mappings[-1] == PortExplicitLineage(
        input_port="candidates",
        item_kind="row",
        role="candidate",
        pairs=((0, 1), (1, 2)),
    )


@pytest.mark.parametrize("keep", [True, False])
async def test_polygon_holes_exterior_and_null_points_are_unmatched(keep: bool) -> None:
    context = NodeExecutionContext(workspace_id=UUID(int=1))
    polygon = "POLYGON ((0 0,5 0,5 5,0 5,0 0),(1 1,3 1,3 3,1 3,1 1))"
    inputs = SpatialJoinInput(
        reference=Table(
            columns=_COLUMNS,
            rows=[{"longitude": x, "latitude": 2} for x in (4, 2, 6, None)],
        ),
        candidates=Table(
            columns=[TableColumn(id="geometry_wkt", title="Area")],
            rows=[{"geometry_wkt": polygon}],
        ),
    )
    config = SpatialJoinConfig(mode="point_in_polygon", include_unmatched=keep)

    result = await SpatialJoinNode().run(context, config, inputs)

    assert [r["candidate_geometry_wkt"] for r in result.joined.rows] == (
        [polygon, None, None, None] if keep else [polygon]
    )


@pytest.mark.parametrize(
    "value",
    [
        "broken",
        "POINT (1 1)",
        "POLYGON EMPTY",
        "POLYGON ((0 0,2 2,0 2,2 0,0 0))",
        "POLYGON ((0 0,0 92,2 2,0 0))",
    ],
)
async def test_malformed_polygon_reports_candidate_row(value: str) -> None:
    context = NodeExecutionContext(workspace_id=UUID(int=1))
    inputs = SpatialJoinInput(
        reference=Table(columns=_COLUMNS, rows=[]),
        candidates=Table(
            columns=[TableColumn(id="geometry_wkt", title="Area")],
            rows=[{"geometry_wkt": value}],
        ),
    )
    config = SpatialJoinConfig(mode="point_in_polygon")

    with pytest.raises(UserFacingNodeError, match="candidates row 1, geometry_wkt"):
        await SpatialJoinNode().run(context, config, inputs)


def test_spatial_join_uses_exact_cache_policy() -> None:
    registration = next(
        node for node in GIS.nodes if node.key == ("gis.spatial_join", 1)
    )

    assert registration.cache_policy is NodeCachePolicy.EXACT


@pytest.mark.parametrize(
    "field, value",
    [
        ("max_rows", 0),
        ("max_rows", 1_000_001),
        ("radius_km", 1001),
        ("boundary_tolerance_m", -1),
        ("boundary_tolerance_m", 101),
    ],
)
def test_join_config_limits(field: str, value: int) -> None:
    with pytest.raises(ValidationError, match=field):
        SpatialJoinConfig.model_validate({field: value})


@pytest.mark.parametrize("second_longitude", [0, 10])
async def test_row_limit_counts_matches_and_unmatched_rows(
    second_longitude: int,
) -> None:
    context = NodeExecutionContext(workspace_id=UUID(int=1))
    inputs = SpatialJoinInput(
        reference=Table(
            columns=_COLUMNS,
            rows=[
                {"longitude": 0, "latitude": 0},
                {"longitude": second_longitude, "latitude": 0},
            ],
        ),
        candidates=Table(columns=_COLUMNS, rows=[{"longitude": 0, "latitude": 0}]),
    )
    config = SpatialJoinConfig(max_rows=1)

    with pytest.raises(UserFacingNodeError, match="limit of 1") as raised:
        await SpatialJoinNode().run(context, config, inputs)

    assert "rows" in str(raised.value)
    assert not context.output_lineage


@pytest.mark.parametrize(
    "tolerance, expected", [(0, ["cover"]), (5, ["cover"]), (6, ["cover", "near"])]
)
async def test_boundary_tolerance_at_high_latitude_orders_covering_polygons_first(
    tolerance: int, expected: list[str]
) -> None:
    context = NodeExecutionContext(workspace_id=UUID(int=1))
    # At 60 degrees north, 0.0001 degrees of longitude is about 5.58 metres.
    inputs = SpatialJoinInput(
        reference=Table(columns=_COLUMNS, rows=[{"longitude": 1.0001, "latitude": 60}]),
        candidates=Table(
            columns=[TableColumn(id=k, title=k) for k in ("geometry_wkt", "name")],
            rows=[
                {
                    "geometry_wkt": "POLYGON ((0 59,1 59,1 61,0 61,0 59))",
                    "name": "near",
                },
                {
                    "geometry_wkt": "POLYGON ((1 59,2 59,2 61,1 61,1 59))",
                    "name": "cover",
                },
            ],
        ),
    )
    config = SpatialJoinConfig(mode="point_in_polygon", boundary_tolerance_m=tolerance)

    result = await SpatialJoinNode().run(context, config, inputs)

    assert [row["candidate_name"] for row in result.joined.rows] == expected


async def test_tolerance_checks_actual_distance_to_hole_boundary() -> None:
    context = NodeExecutionContext(workspace_id=UUID(int=1))
    polygon = "POLYGON ((0 0,5 0,5 5,0 5,0 0),(1 1,3 1,3 3,1 3,1 1))"
    inputs = SpatialJoinInput(
        reference=Table(
            columns=_COLUMNS,
            rows=[
                {"longitude": 1.00005, "latitude": 2},
                {"longitude": 2, "latitude": 2},
            ],
        ),
        candidates=Table(
            columns=[TableColumn(id="geometry_wkt", title="Area")],
            rows=[{"geometry_wkt": polygon}],
        ),
    )
    config = SpatialJoinConfig(mode="point_in_polygon", boundary_tolerance_m=6)

    result = await SpatialJoinNode().run(context, config, inputs)

    assert [row["candidate_geometry_wkt"] for row in result.joined.rows] == [
        polygon,
        None,
    ]


async def test_radius_joins_sparse_properties_and_keeps_original_feature_indices() -> (
    None
):
    context = NodeExecutionContext(workspace_id=UUID(int=1))
    inputs = SpatialJoinInput(
        reference=Table(columns=_COLUMNS, rows=[{"longitude": 0, "latitude": 0}]),
        candidates=GeoFeatureCollection.from_features(
            [
                {"type": "Feature", "geometry": None, "properties": None},
                {
                    "type": "Feature",
                    "geometry": {"type": "Point", "coordinates": [0.01, 0]},
                    "properties": {"name": "east"},
                },
                {
                    "type": "Feature",
                    "geometry": {"type": "Point", "coordinates": [0, 0]},
                    "properties": {"code": 7},
                },
                {
                    "type": "Feature",
                    "geometry": {"type": "Point", "coordinates": [1, 0]},
                    "properties": {"code": 8},
                },
            ],
            "places",
        ),
    )
    config = SpatialJoinConfig(candidate_prefix="place_", radius_km=2, max_rows=2)

    result = await SpatialJoinNode().run(context, config, inputs)

    assert [col.id for col in result.joined.columns] == [
        "longitude",
        "latitude",
        "join_distance_km",
        "place_name",
        "place_code",
    ]
    first, second = result.joined.rows
    assert (first["place_name"], first["place_code"], first["join_distance_km"]) == (
        None,
        7,
        0,
    )
    assert (second["place_name"], second["place_code"]) == ("east", None)
    distance = second["join_distance_km"]
    assert isinstance(distance, float)
    assert 1.113194 < distance < 1.113196
    assert context.output_lineage["joined"].mappings == (
        PortExplicitLineage(
            input_port="reference",
            item_kind="row",
            role="reference",
            pairs=((0, 0), (1, 0)),
        ),
        PortExplicitLineage(
            input_port="candidates",
            item_kind="feature",
            role="candidate",
            pairs=((0, 2), (1, 1)),
        ),
    )


async def test_polygon_features_join_without_wkt_and_skip_null_geometry() -> None:
    context = NodeExecutionContext(workspace_id=UUID(int=1))
    inputs = SpatialJoinInput(
        reference=Table(columns=_COLUMNS, rows=[{"longitude": 1, "latitude": 0.5}]),
        candidates=GeoFeatureCollection.from_features(
            [
                {
                    "type": "Feature",
                    "geometry": None,
                    "properties": {"name": "missing"},
                },
                {
                    "type": "Feature",
                    "geometry": {
                        "type": "Polygon",
                        "coordinates": [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]],
                    },
                    "properties": {"name": "west"},
                },
                {
                    "type": "Feature",
                    "geometry": {
                        "type": "MultiPolygon",
                        "coordinates": [[[[1, 0], [2, 0], [2, 1], [1, 1], [1, 0]]]],
                    },
                    "properties": {"name": "east"},
                },
            ],
            "regions",
        ),
    )
    config = SpatialJoinConfig(mode="point_in_polygon")

    result = await SpatialJoinNode().run(context, config, inputs)

    assert result.joined.rows == [
        {"longitude": 1, "latitude": 0.5, "candidate_name": "west"},
        {"longitude": 1, "latitude": 0.5, "candidate_name": "east"},
    ]
    assert context.output_lineage["joined"].mappings[-1] == PortExplicitLineage(
        input_port="candidates",
        item_kind="feature",
        role="candidate",
        pairs=((0, 1), (1, 2)),
    )


@pytest.mark.parametrize(
    "mode, expected",
    [("radius", "Point"), ("point_in_polygon", "Polygon or MultiPolygon")],
)
async def test_incompatible_geometry_identifies_feature_and_required_type(
    mode: Literal["radius", "point_in_polygon"], expected: str
) -> None:
    context = NodeExecutionContext(workspace_id=UUID(int=1))
    inputs = SpatialJoinInput(
        reference=Table(columns=_COLUMNS, rows=[]),
        candidates=GeoFeatureCollection.from_features(
            [
                {
                    "type": "Feature",
                    "geometry": {"type": "LineString", "coordinates": [[0, 0], [1, 1]]},
                },
            ],
            "lines",
        ),
    )
    config = SpatialJoinConfig(mode=mode)

    with pytest.raises(UserFacingNodeError, match=f"candidates feature 1.*{expected}"):
        await SpatialJoinNode().run(context, config, inputs)


async def test_tolerance_finds_the_nearest_point_on_a_sloping_edge_in_local_units() -> (
    None
):
    context = NodeExecutionContext(workspace_id=UUID(int=1))
    # At 60° N, the diagonal edge is about 50 m away. Minimizing distance in
    # unscaled degrees instead picks a boundary point more than 62 m away.
    polygon = "POLYGON ((0 59,2 61,0 61,0 59))"
    inputs = SpatialJoinInput(
        reference=Table(columns=_COLUMNS, rows=[{"longitude": 1.001, "latitude": 60}]),
        candidates=Table(
            columns=[TableColumn(id="geometry_wkt", title="Area")],
            rows=[{"geometry_wkt": polygon}],
        ),
    )
    config = SpatialJoinConfig(mode="point_in_polygon", boundary_tolerance_m=51)

    result = await SpatialJoinNode().run(context, config, inputs)

    assert result.joined.rows[0]["candidate_geometry_wkt"] == polygon
