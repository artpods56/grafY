import asyncio
from typing import cast

import pytest
from grafy_api.features.artifacts.images.rendering import DisplayRenderer
from grafy_api.features.artifacts.images.targeting import (
    ResolvedTiffTarget,
    stored_tiff_source,
)
from grafy_api.ports.tiler import (
    ImageFrame,
    TilerPort,
    TiffSource,
    TileExtension,
    TilerImage,
)
from PIL import Image

from apps.api.tests.features.artifacts.raster_support import (
    CanvasTiler,
    make,
    open_image,
    rgba,
)


@pytest.mark.parametrize("offset", [0, 13])
async def test_framed_picture_keeps_transparent_margins_and_native_alignment(
    offset: int,
) -> None:
    page = Image.new("RGBA", (1024, 512))
    page.paste("red", (offset + 200, 107, offset + 240, 147))
    harness = await make(page, [], max_level=10)
    renderer = DisplayRenderer(cast(TilerPort, harness.tiler), {})
    source = stored_tiff_source(harness.tiff, page=0)
    target = ResolvedTiffTarget(source, harness.tiff.ref())
    info = await harness.tiler.info(source)

    body = await renderer.framed_card(
        target,
        edge=256,
        info=info,
        frame=ImageFrame(col=offset, row=7, width=512, height=256),
        mask_entry=None,
        etag="test",
    )
    picture = open_image(body)

    assert picture.size == (256, 128)
    assert rgba(picture, 110, 60)[0] > 240
    assert rgba(picture, 110, 0)[3] == 0
    assert rgba(picture, 110, 127)[3] == 0


async def test_whole_frame_uses_only_one_thumbnail() -> None:
    harness = await make(Image.new("RGB", (512, 256), "blue"), [], max_level=9)
    renderer = DisplayRenderer(cast(TilerPort, harness.tiler), {})
    source = stored_tiff_source(harness.tiff, page=0)
    target = ResolvedTiffTarget(source, harness.tiff.ref())
    info = await harness.tiler.info(source)

    body = await renderer.framed_card(
        target,
        edge=256,
        info=info,
        frame=ImageFrame(col=0, row=0, width=512, height=256),
        mask_entry=None,
        etag="test",
    )

    assert open_image(body).size == (256, 128)
    assert len(harness.tiler.thumbnails) == 1
    assert not harness.tiler.tiles


class SerialTiler(CanvasTiler):
    busy = False

    async def tile(
        self, source: TiffSource, *, z: int, x: int, y: int, extension: TileExtension
    ) -> TilerImage:
        assert not self.busy, "A second tile started before the first finished"
        self.busy = True
        try:
            # Yield to any other requests scheduled in the same batch.
            ready = asyncio.Event()
            asyncio.get_running_loop().call_soon(ready.set)
            await ready.wait()
            return await super().tile(source, z=z, x=x, y=y, extension=extension)
        finally:
            self.busy = False


async def test_span_of_2050_is_read_one_tile_at_a_time() -> None:
    page = Image.new("RGB", (2100, 10), "blue")
    harness = await make(page, [], max_level=0)
    tiler = SerialTiler(page, max_level=0)
    renderer = DisplayRenderer(cast(TilerPort, tiler), {})
    source = stored_tiff_source(harness.tiff, page=0)
    target = ResolvedTiffTarget(source, harness.tiff.ref())
    info = await tiler.info(source)

    body = await renderer.framed_card(
        target,
        edge=1024,
        info=info,
        frame=ImageFrame(col=1, row=0, width=2050, height=10),
        mask_entry=None,
        etag="test",
    )

    assert open_image(body).size == (1024, 5)
    assert tiler.tiles == [(0, x, 0) for x in range(9)]
