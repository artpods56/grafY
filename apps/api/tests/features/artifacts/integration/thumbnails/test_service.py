from __future__ import annotations

import asyncio
from uuid import UUID

import pytest
from grafy_api.ports.tiler import ImageProxyError
from PIL import Image

from apps.api.tests.features.artifacts.raster_support import (
    WS,
    grayscale,
    make,
    make_masked,
    open_image,
    rgba,
)


async def test_thumbnail_service_routes_a_virtual_raster_to_the_image_service() -> None:
    harness = await make(
        Image.new("RGB", (80, 40), (220, 30, 30)), [grayscale()], max_level=0
    )
    via_images = await harness.images.thumbnail(
        WS, harness.virtual.id, edge=128, page=0, if_none_match=None
    )
    via_thumbs = await harness.thumbnails.thumbnail(
        WS, harness.virtual.id, edge=128, page=0, if_none_match=None
    )
    assert via_thumbs.body == via_images.body
    assert via_thumbs.etag == via_images.etag
    assert harness.storage.load_calls == 0
    cached = await harness.thumbnails.thumbnail(
        WS, harness.virtual.id, edge=128, page=0, if_none_match=via_thumbs.etag
    )
    assert cached.not_modified is True


async def test_masked_card_shares_one_render_and_preserves_full_viewer_thumbnail() -> (
    None
):
    image = Image.new("RGB", (1024, 1024), "red")
    image.paste("blue", (512, 0, 1024, 1024))
    harness = await make_masked(image, pixel_bounds=(448, 320, 576, 384), max_level=10)

    async def card(edge: int = 1024, etag: str | None = None):
        return await harness.thumbnails.thumbnail(
            WS, harness.virtual.id, edge=edge, page=0, if_none_match=etag
        )

    first, second = await asyncio.gather(card(), card())
    assert first == second == await card()
    assert first.content_type == "image/webp"
    opened = open_image(first.body)
    assert opened.size == (128, 64)
    assert rgba(opened, 10, 20)[0] > 240
    assert rgba(opened, 110, 20)[2] > 240
    assert (await card(etag=first.etag)).not_modified
    assert harness.tiler.tiles == [(10, 1, 1), (10, 2, 1)]
    assert not harness.tiler.thumbnails
    assert (await card(edge=256)).etag != first.etag
    full = await harness.images.thumbnail(
        WS, harness.virtual.id, edge=1024, page=0, if_none_match=first.etag
    )
    assert full.etag != first.etag
    assert open_image(full.body).size == image.size
    with pytest.raises(ImageProxyError) as denied:
        await harness.thumbnails.thumbnail(
            UUID(int=999),
            harness.virtual.id,
            edge=1024,
            page=0,
            if_none_match=first.etag,
        )
    assert denied.value.status == 404


async def test_masked_card_uses_a_bounded_level_and_applies_transforms() -> None:
    harness = await make_masked(
        Image.new("RGB", (1024, 1024), "red"),
        pixel_bounds=(0, 0, 1024, 512),
        max_level=10,
        steps=[grayscale()],
    )
    read = await harness.thumbnails.thumbnail(
        WS, harness.virtual.id, edge=128, page=0, if_none_match=None
    )
    opened = open_image(read.body)
    assert opened.size == (128, 64)
    assert harness.tiler.tiles == [(7, 0, 0)]
    red, green, blue, alpha = rgba(opened, 60, 30)
    assert max(red, green, blue) - min(red, green, blue) <= 2
    assert alpha == 255
