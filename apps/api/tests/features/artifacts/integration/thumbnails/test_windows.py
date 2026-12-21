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


async def test_window_highlight_uses_the_full_masked_page_and_revalidates() -> None:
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
    assert image.size == (256, 128)
    assert rgba(image, 0, 0)[3] == 0
    assert rgba(image, 64, 48)[0] > 170
    assert rgba(image, 80, 48)[2] > 150
    assert not harness.tiler.tiles

    second = await harness.thumbnails.thumbnail(
        WS, artifact.id, edge=256, page=0, if_none_match=first.etag
    )
    cached = await harness.thumbnails.thumbnail(
        WS, artifact.id, edge=256, page=0, if_none_match=None
    )

    assert second.not_modified and not second.body
    assert cached == first
    assert len(harness.tiler.thumbnails) == 1


async def test_distinct_window_coordinates_do_not_share_a_cache_entry() -> None:
    harness = await make(Image.new("RGB", (1024, 512), "blue"), [], max_level=10)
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
