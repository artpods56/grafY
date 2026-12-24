"""TileJSON zoom ranges of a tightly masked single virtual raster."""

from typing import cast

import pytest
from grafy_api.features.artifacts.geo.tiff import fit_min_zoom, load_geo_tiff
from grafy_api.ports.tiler import TilerPort
from PIL import Image

from apps.api.tests.features.artifacts.raster_support import (
    WS,
    add_map_layer,
    make_masked,
)


# Both masks cover the same ~0.023 degree square of the sheet (12/512 = 6/256),
# tight enough that the fitted min zoom lands two levels above the source's own
# max zoom, where the advertised range used to invert.
@pytest.mark.parametrize(
    ("edge", "pixel_bounds", "min_zoom", "max_zoom"),
    [
        pytest.param(
            512, (250.0, 250.0, 262.0, 262.0), 0, 22, id="natural-min-past-source-max"
        ),
        pytest.param(
            256, (125.0, 125.0, 131.0, 131.0), 0, 10, id="natural-min-past-layer-max"
        ),
    ],
)
async def test_tightly_masked_scan_tilejson_never_inverts_its_zoom_range(
    edge: int,
    pixel_bounds: tuple[float, float, float, float],
    min_zoom: int,
    max_zoom: int,
) -> None:
    # Prepare
    harness = await make_masked(
        Image.new("RGB", (edge, edge), (10, 200, 30)), pixel_bounds=pixel_bounds
    )
    assert harness.tiles is not None
    layer = await add_map_layer(harness, min_zoom=min_zoom, max_zoom=max_zoom)
    source = await load_geo_tiff(harness.tiff, cast(TilerPort, harness.tiler))

    # Act
    tilejson = await harness.tiles.load_raster_tilejson(layer, workspace_id=WS)

    # Assert
    natural_min_zoom = fit_min_zoom(tilejson.bounds)
    # The tight mask really does push the natural min zoom past both ceilings,
    # which is what used to advertise minzoom > maxzoom.
    assert natural_min_zoom > min(source.max_zoom, max_zoom)
    assert tilejson.minzoom <= tilejson.maxzoom
    assert min_zoom <= tilejson.minzoom <= tilejson.maxzoom <= max_zoom
    for z in {tilejson.minzoom, tilejson.maxzoom}:
        # The tile endpoint accepts every advertised zoom; the far corner tile
        # holds no masked pixels, so it answers None instead of raising.
        assert (
            await harness.tiles.load_raster_tile(layer, workspace_id=WS, z=z, x=0, y=0)
            is None
        )
