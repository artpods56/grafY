"""Tile planning and bounded fetching for headless map underlays."""

import asyncio
from io import BytesIO
from uuid import UUID, uuid4

import pytest
from grafy_api.features.artifacts.geo.contracts import GeoRasterRenderSourceResponse
from grafy_api.features.renders.draw.camera import MapCamera, MapViewportSpec
from grafy_api.features.renders.resolution.wms import (
    WMS_UNDERLAY_TILE_BUDGET,
    TiledLayer,
    UnderlayLimits,
    choose_zoom,
    fetch_underlays,
    layer_artifact_id,
    plan_tiles,
    tile_bounds,
    visible_part,
)
from grafy_api.ports.wms import GeoTileRead
from grafy_core.artifacts import ArtifactObject
from PIL import Image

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


@pytest.mark.parametrize("z", [0, 4, 15, 22])
def test_plan_tiles_excludes_the_tiles_past_an_exact_tile_boundary(z: int) -> None:
    x, y = (1 << z) // 3, (1 << z) // 3

    planned = plan_tiles(tile_bounds(z, x, y), z)

    assert planned == [(x, y)]


def test_plan_tiles_counts_an_exact_quadrant_as_64_tiles() -> None:
    planned = plan_tiles(tile_bounds(1, 0, 0), 4)

    assert planned == [(x, y) for y in range(8) for x in range(8)]


def test_visible_part_crops_a_layer_and_drops_one_outside_the_view() -> None:
    view = (10.0, 40.0, 20.0, 50.0)

    cropped = visible_part((15.0, 30.0, 40.0, 45.0), view)
    outside = visible_part((30.0, 30.0, 40.0, 45.0), view)
    across_the_dateline = visible_part((170.0, 30.0, -170.0, 45.0), view)

    assert cropped == (15.0, 40.0, 20.0, 45.0)
    assert outside is None
    assert across_the_dateline == (10.0, 40.0, 20.0, 45.0)


def _png(edge: int = 256) -> bytes:
    buffer = BytesIO()
    Image.new("RGB", (edge, edge), "red").save(buffer, format="PNG")
    return buffer.getvalue()


def _layer(*, min_zoom: int = 0, max_zoom: int = 22) -> TiledLayer:
    return TiledLayer(
        artifact=ArtifactObject(
            workspace_id=_WORKSPACE_ID,
            artifact_type="geo.map_layer",
            schema_version=1,
            content_type="application/json",
            storage_backend="inline",
            inline_payload={},
            id=uuid4(),
        ),
        bounds=_WORLD_BOUNDS,
        min_zoom=min_zoom,
        max_zoom=max_zoom,
        opacity=1.0,
    )


class _Tiles:
    """A geo tile service that answers every tile with the same bytes."""

    def __init__(self, content: bytes | None) -> None:
        self.requests: list[tuple[UUID, int, int, int]] = []
        self._content = content

    async def get(self, workspace_id: UUID, artifact_id: UUID) -> ArtifactObject | None:
        raise AssertionError("layers are already loaded")

    async def load_feature_geojson(
        self, artifact: ArtifactObject, *, include_indices: bool = False
    ) -> bytes:
        raise AssertionError("underlays have no features")

    async def load_raster_tile(
        self,
        artifact: ArtifactObject,
        *,
        workspace_id: UUID,
        z: int,
        x: int,
        y: int,
    ) -> GeoTileRead | None:
        self.requests.append((artifact.id, z, x, y))
        if self._content is None:
            return None
        return GeoTileRead(content=self._content, content_type="image/png", etag=None)


class _GatedTiles(_Tiles):
    """Holds every request until released and records how many ran at once."""

    def __init__(self, content: bytes, *, expected: int) -> None:
        super().__init__(content)
        self.peak = 0
        self.reached = asyncio.Event()
        self.release = asyncio.Event()
        self._active = 0
        self._expected = expected

    async def load_raster_tile(
        self,
        artifact: ArtifactObject,
        *,
        workspace_id: UUID,
        z: int,
        x: int,
        y: int,
    ) -> GeoTileRead | None:
        self._active += 1
        self.peak = max(self.peak, self._active)
        if self._active == self._expected:
            self.reached.set()
        await self.release.wait()
        self._active -= 1
        return await super().load_raster_tile(
            artifact, workspace_id=workspace_id, z=z, x=x, y=y
        )


_CAMERA = MapCamera.at(MapViewportSpec(19.0, 52.0, 10.0, 0.0), 1000, 700)


async def test_layers_of_one_pane_share_the_tile_budget() -> None:
    tiles = _Tiles(_png())
    layers = [_layer() for _ in range(5)]

    underlays = await fetch_underlays(
        tiles,
        layers,
        workspace_id=_WORKSPACE_ID,
        camera=_CAMERA,
        limits=UnderlayLimits(),
    )

    assert len(tiles.requests) <= WMS_UNDERLAY_TILE_BUDGET
    assert {artifact_id for artifact_id, _, _, _ in tiles.requests} == {
        layer.artifact.id for layer in layers
    }
    assert all(layer.pictures for layer in underlays.layers)
    assert underlays.complete


async def test_a_layer_that_cannot_fit_the_shared_budget_is_reported() -> None:
    tiles = _Tiles(_png())
    layers = [_layer(min_zoom=10) for _ in range(5)]

    underlays = await fetch_underlays(
        tiles,
        layers,
        workspace_id=_WORKSPACE_ID,
        camera=_CAMERA,
        limits=UnderlayLimits(),
    )

    assert 0 < len(tiles.requests) <= WMS_UNDERLAY_TILE_BUDGET
    assert any(not layer.pictures for layer in underlays.layers)
    assert not underlays.complete


async def test_tile_fetches_never_exceed_the_concurrency_limit() -> None:
    tiles = _GatedTiles(_png(), expected=3)
    fetching = asyncio.create_task(
        fetch_underlays(
            tiles,
            [_layer()],
            workspace_id=_WORKSPACE_ID,
            camera=_CAMERA,
            limits=UnderlayLimits(timeout_seconds=60.0, concurrent_tiles=3),
        )
    )

    await tiles.reached.wait()
    tiles.release.set()
    underlays = await fetching

    assert tiles.peak == 3
    assert len(tiles.requests) > 3
    assert underlays.complete


async def test_the_response_byte_cap_stops_fetching_and_keeps_earlier_tiles() -> None:
    content = _png()
    tiles = _Tiles(content)

    underlays = await fetch_underlays(
        tiles,
        [_layer()],
        workspace_id=_WORKSPACE_ID,
        camera=_CAMERA,
        limits=UnderlayLimits(concurrent_tiles=1, response_bytes=len(content) * 2),
    )

    assert len(underlays.layers[0].pictures) == 2
    assert len(tiles.requests) == 3
    assert not underlays.complete


@pytest.mark.parametrize("content", [_png(2048), b"", b"not a picture", _png()[:200]])
async def test_unusable_tiles_are_left_out_and_reported(content: bytes) -> None:
    underlays = await fetch_underlays(
        _Tiles(content),
        [_layer()],
        workspace_id=_WORKSPACE_ID,
        camera=_CAMERA,
        limits=UnderlayLimits(),
    )

    assert underlays.layers[0].pictures == ()
    assert not underlays.complete


async def test_tiles_a_source_has_no_pixels_for_leave_the_underlay_complete() -> None:
    underlays = await fetch_underlays(
        _Tiles(None),
        [_layer()],
        workspace_id=_WORKSPACE_ID,
        camera=_CAMERA,
        limits=UnderlayLimits(),
    )

    assert underlays.layers[0].pictures == ()
    assert underlays.complete


async def test_an_already_expired_deadline_fetches_no_tiles() -> None:
    # Prepare
    tiles = _Tiles(_png())
    expired = asyncio.get_running_loop().time() - 1.0

    # Act
    underlays = await fetch_underlays(
        tiles,
        [_layer(), _layer()],
        workspace_id=_WORKSPACE_ID,
        camera=_CAMERA,
        limits=UnderlayLimits(),
        deadline=expired,
    )

    # Assert
    assert tiles.requests == []
    assert all(layer.pictures == () for layer in underlays.layers)
    # complete=False is what the pane resolution reports as truncated=True.
    assert not underlays.complete
