"""WMS underlay planning for headless map panes."""

from uuid import UUID

import pytest
from grafy_api.features.artifacts.geo.contracts import GeoRasterRenderSourceResponse
from grafy_api.features.renders.resolution.wms import (
    WMS_UNDERLAY_TILE_BUDGET,
    choose_zoom,
    layer_artifact_id,
    plan_tiles,
    tile_bounds,
)

_LAYER_ID = UUID("00000000-0000-4000-8000-0000000000e1")
_WORKSPACE_ID = UUID("00000000-0000-0000-0000-0000000000a1")
_SMALL_BOUNDS = (2.0, 48.0, 2.2, 48.2)
_WORLD_BOUNDS = (-180.0, -85.0, 180.0, 85.0)


def _wms_source(
    tilejson_url: str,
    bounds: tuple[float, float, float, float] = _SMALL_BOUNDS,
) -> GeoRasterRenderSourceResponse:
    return GeoRasterRenderSourceResponse(
        artifact_id=None, tilejson_url=tilejson_url, bounds=bounds
    )


def test_layer_artifact_id_reads_the_map_layer_artifact_from_the_tilejson_url() -> None:
    source = _wms_source(
        f"/v1/workspaces/{_WORKSPACE_ID}/artifacts/{_LAYER_ID}/geo/raster/tilejson.json"
    )

    assert layer_artifact_id(source) == _LAYER_ID


def test_layer_artifact_id_returns_none_when_the_url_names_no_layer_artifact() -> None:
    source = _wms_source("https://tiles.example.com/{z}/{x}/{y}.png")

    assert layer_artifact_id(source) is None


def test_plan_tiles_covers_the_bounds_and_tile_bounds_invert_the_plan() -> None:
    tiles = plan_tiles(_SMALL_BOUNDS, 10)

    assert tiles
    planned = [tile_bounds(10, x, y) for x, y in tiles]
    assert min(b[0] for b in planned) <= _SMALL_BOUNDS[0]
    assert min(b[1] for b in planned) <= _SMALL_BOUNDS[1]
    assert max(b[2] for b in planned) >= _SMALL_BOUNDS[2]
    assert max(b[3] for b in planned) >= _SMALL_BOUNDS[3]
    for x, y in tiles:
        assert 0 <= x < 1024
        assert 0 <= y < 1024


def test_plan_tiles_maps_the_whole_world_to_one_tile_at_zoom_zero() -> None:
    assert plan_tiles(_WORLD_BOUNDS, 0) == [(0, 0)]

    west, south, east, north = tile_bounds(0, 0, 0)

    assert west == -180.0
    assert east == 180.0
    assert south == pytest.approx(-85.05112878)  # pyright: ignore[reportUnknownMemberType]
    assert north == pytest.approx(85.05112878)  # pyright: ignore[reportUnknownMemberType]


def test_choose_zoom_prefers_the_viewport_zoom_inside_the_layer_range() -> None:
    zoom = choose_zoom(_SMALL_BOUNDS, min_zoom=0, max_zoom=22, viewport_zoom=10.0)

    assert zoom == 10


def test_choose_zoom_clamps_the_viewport_zoom_to_the_layer_range() -> None:
    assert choose_zoom(_SMALL_BOUNDS, min_zoom=0, max_zoom=6, viewport_zoom=20.0) == 6
    assert choose_zoom(_SMALL_BOUNDS, min_zoom=5, max_zoom=22, viewport_zoom=2.0) == 5


def test_choose_zoom_lowers_the_zoom_until_the_bounds_fit_the_tile_budget() -> None:
    zoom = choose_zoom(_WORLD_BOUNDS, min_zoom=0, max_zoom=22, viewport_zoom=None)

    assert zoom is not None
    assert len(plan_tiles(_WORLD_BOUNDS, zoom)) <= WMS_UNDERLAY_TILE_BUDGET
    assert len(plan_tiles(_WORLD_BOUNDS, zoom + 1)) > WMS_UNDERLAY_TILE_BUDGET


def test_choose_zoom_returns_none_when_the_bounds_exceed_the_budget_at_min_zoom() -> (
    None
):
    zoom = choose_zoom(_WORLD_BOUNDS, min_zoom=4, max_zoom=22, viewport_zoom=None)

    assert zoom is None


def test_choose_zoom_returns_none_for_an_inverted_layer_range() -> None:
    zoom = choose_zoom(_SMALL_BOUNDS, min_zoom=7, max_zoom=3, viewport_zoom=None)

    assert zoom is None
