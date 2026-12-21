from __future__ import annotations

from uuid import UUID

import pytest
from grafy_api.ports.tiler import ImageProxyError
from PIL import Image

from apps.api.tests.features.artifacts.raster_support import (
    WS,
    make,
    make_masked,
    open_image,
    rgba,
    store_window,
)


async def test_window_crops_the_masked_page_and_revalidates() -> None:
    harness = await make_masked(
        Image.new("RGB", (1024, 512), "blue"),
        pixel_bounds=(224, 96, 416, 288),
        max_level=10,
    )
    artifact = await store_window(harness)

    first = await harness.thumbnails.thumbnail(
        WS, artifact.id, edge=256, page=0, if_none_match=None
    )
    image = open_image(first.body)

    assert first.content_type == "image/webp"
    assert image.size == (128, 128)
    for x, y in [(0, 0), (64, 48), (127, 127)]:
        red, _, blue, alpha = rgba(image, x, y)
        assert red < 10 and blue > 245 and alpha == 255
    assert harness.tiler.tiles == [(10, 1, 0)]

    second = await harness.thumbnails.thumbnail(
        WS, artifact.id, edge=256, page=0, if_none_match=first.etag
    )
    cached = await harness.thumbnails.thumbnail(
        WS, artifact.id, edge=256, page=0, if_none_match=None
    )

    assert second.not_modified and not second.body
    assert cached == first
    assert harness.tiler.tiles == [(10, 1, 0)]


async def test_distinct_window_coordinates_do_not_share_a_cache_entry() -> None:
    image = Image.new("RGB", (1024, 512), "blue")
    image.paste("red", (512, 0, 1024, 512))
    harness = await make(image, [], max_level=10)
    left = await store_window(harness, virtual=False)
    right = await store_window(harness, col=512, virtual=False)

    first = await harness.thumbnails.thumbnail(
        WS, left, edge=128, page=0, if_none_match=None
    )
    second = await harness.thumbnails.thumbnail(
        WS, right, edge=128, page=0, if_none_match=first.etag
    )

    assert second.etag != first.etag
    assert second.body != first.body


@pytest.mark.parametrize(
    ("workspace", "page", "col", "expected"),
    [(WS, 1, 256, 404), (UUID(int=99), 0, 256, 404), (WS, 0, 900, 422)],
)
async def test_invalid_window_thumbnail_does_not_read_pixels(
    workspace: UUID, page: int, col: int, expected: int
) -> None:
    harness = await make(Image.new("RGB", (1024, 512), "blue"), [], max_level=10)
    artifact = await store_window(harness, col=col)

    with pytest.raises(ImageProxyError) as denied:
        await harness.thumbnails.thumbnail(
            workspace, artifact, edge=256, page=page, if_none_match=None
        )

    assert denied.value.status == expected
    assert not harness.tiler.thumbnails


async def test_masked_card_reads_jpeg_tiles() -> None:
    harness = await make_masked(
        Image.new("RGB", (512, 512), "blue"), tile_format="jpg", max_level=1
    )

    card = await harness.thumbnails.thumbnail(
        WS, harness.virtual.id, edge=256, page=0, if_none_match=None
    )

    assert card.content_type == "image/webp"
    assert open_image(card.body).size == (100, 100)


async def test_window_outside_mask_has_one_transparent_pixel() -> None:
    harness = await make_masked(Image.new("RGB", (512, 512), "blue"))
    artifact = await store_window(harness)

    card = await harness.thumbnails.thumbnail(
        WS, artifact, edge=256, page=0, if_none_match=None
    )
    image = open_image(card.body)

    assert image.size == (1, 1)
    assert rgba(image, 0, 0)[3] == 0
    assert not harness.tiler.tiles
