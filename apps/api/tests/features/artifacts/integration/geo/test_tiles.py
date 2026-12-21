from __future__ import annotations

import pytest
from grafy_core.raster.windows import TiffPixelWindow
from PIL import Image

from apps.api.tests.features.artifacts.raster_support import (
    MASK_FILL,
    WS,
    add_map_layer,
    assert_close_sequence,
    make_masked,
    open_image,
)


@pytest.mark.parametrize("via_map_layer", [False, True])
@pytest.mark.parametrize(
    "window", [None, TiffPixelWindow(page=2, col=20, row=30, width=300, height=300)]
)
async def test_gis_services_render_masked_virtual_raster(
    via_map_layer: bool, window: TiffPixelWindow | None
) -> None:
    harness = await make_masked(
        Image.new("RGB", (512, 512), (10, 200, 30)), window=window
    )
    assert harness.geo is not None
    assert harness.tiles is not None
    artifact = await add_map_layer(harness) if via_map_layer else harness.virtual
    # Prime the same TIFF's page-zero cache before resolving the virtual raster.
    await harness.tiles.load_raster_tilejson(harness.tiff, workspace_id=WS)
    expected_bounds = (
        10.0 + 100.0 / 512,
        41.0 - 200.0 / 512,
        10.0 + 200.0 / 512,
        41.0 - 100.0 / 512,
    )

    render = await harness.geo.load_geo_render(artifact, workspace_id=WS)
    assert_close_sequence(render.initial_bounds, expected_bounds)
    [rendered] = render.layers
    assert rendered.source.kind == "raster"
    assert_close_sequence(rendered.source.bounds, expected_bounds)

    tilejson = await harness.tiles.load_raster_tilejson(artifact, workspace_id=WS)
    assert_close_sequence(tilejson.bounds, expected_bounds)
    assert harness.tiler.info_pages == ([0, 2] if window else [0])

    disjoint = await harness.tiles.load_raster_tile(
        artifact, workspace_id=WS, z=2, x=0, y=0
    )
    assert disjoint is None
    assert harness.tiler.geo_tiles == []

    boundary = await harness.tiles.load_raster_tile(
        artifact, workspace_id=WS, z=2, x=2, y=1
    )
    assert boundary is not None
    assert boundary.content_type == "image/png"
    assert harness.tiler.geo_tiles == [(2, 2, 1)]
    assert harness.tiler.geo_tile_pages == [2 if window else 0]
    opened = open_image(boundary.content)
    assert opened.mode == "RGBA"
    rgba = opened.convert("RGBA")
    pixels: list[tuple[int, int, int, int]] = []
    for y in range(rgba.height):
        for x in range(rgba.width):
            pixel = rgba.getpixel((x, y))
            assert isinstance(pixel, tuple)
            pixels.append((int(pixel[0]), int(pixel[1]), int(pixel[2]), int(pixel[3])))
    transparent = next(pixel for pixel in pixels if pixel[3] == 0)
    opaque = next(pixel for pixel in pixels if pixel[3] == 255)
    assert transparent[:3] == MASK_FILL
    assert opaque == (10, 200, 30, 255)
