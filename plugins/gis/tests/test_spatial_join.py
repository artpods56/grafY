from uuid import UUID

import pytest
from grafy_core.artifacts.lineage import PortExplicitLineage
from grafy_core.contracts.table import Table, TableColumn
from grafy_core.nodes import NodeExecutionContext, UserFacingNodeError
from grafy_plugin_gis.join.spatial_join import (
    SpatialJoinConfig,
    SpatialJoinInput,
    SpatialJoinNode,
)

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
