from __future__ import annotations

import pytest
from grafy_api.ports.tiler import ImageProxyError
from grafy_core.domain.identity import (
    ActorContext,
    WorkspaceAccess,
    WorkspaceMembership,
    WorkspaceRole,
)
from grafy_core.raster.transforms import apply_raster_steps
from PIL import Image

from apps.api.tests.features.artifacts.raster_support import (
    IMAGE_TRANSFORMS_BY_KEY,
    USER,
    WS,
    alphas,
    encode_png,
    grayscale,
    is_fully_transparent,
    make,
    max_channel_diff,
    normalize,
    open_image,
    rgb,
    sheet,
)


async def test_tiles_match_a_full_frame_normalize_across_the_seam() -> None:
    source = sheet()
    steps = [normalize(35)]
    harness = await make(source, steps, max_level=1)
    left = await harness.images.tile(
        WS,
        harness.virtual.id,
        z=1,
        x=0,
        y=0,
        extension="png",
        page=0,
        if_none_match=None,
    )
    right = await harness.images.tile(
        WS,
        harness.virtual.id,
        z=1,
        x=1,
        y=0,
        extension="png",
        page=0,
        if_none_match=None,
    )
    raw = await harness.images.tile(
        WS, harness.tiff.id, z=1, x=0, y=0, extension="png", page=0, if_none_match=None
    )
    assert left.etag != raw.etag
    again = await harness.images.tile(
        WS,
        harness.virtual.id,
        z=1,
        x=0,
        y=0,
        extension="png",
        page=0,
        if_none_match=left.etag,
    )
    assert again.not_modified is True
    assert again.body == b""

    stitched = Image.new("RGB", (512, 256))
    stitched.paste(open_image(left.body).convert("RGB"), (0, 0))
    stitched.paste(open_image(right.body).convert("RGB"), (256, 0))
    full = open_image(
        apply_raster_steps(
            encode_png(source),
            steps,
            IMAGE_TRANSFORMS_BY_KEY,
            width=512,
            height=512,
            scale=1.0,
        )
    ).crop((0, 0, 512, 256))
    diff, where = max_channel_diff(stitched, full)
    assert diff <= 2, f"tile seam differs by {diff} at {where}"


async def test_transparent_tiles_keep_their_alpha() -> None:
    blank = Image.new("RGBA", (32, 24), (255, 0, 0, 0))
    harness = await make(blank, [normalize(25)], max_level=0)
    untouched = await harness.images.tile(
        WS,
        harness.virtual.id,
        z=0,
        x=0,
        y=0,
        extension="png",
        page=0,
        if_none_match=None,
    )
    direct = encode_png(blank)
    assert untouched.body == direct
    assert is_fully_transparent(untouched.body)
    assert open_image(untouched.body).getpixel((0, 0)) != (255, 255, 255, 255)

    mixed = Image.new("RGBA", (32, 16), (0, 0, 255, 255))
    for y in range(16):
        for x in range(16):
            mixed.putpixel((x, y), (255, 0, 0, 0))
    mixed_harness = await make(mixed, [grayscale()], max_level=0)
    rendered = await mixed_harness.images.tile(
        WS,
        mixed_harness.virtual.id,
        z=0,
        x=0,
        y=0,
        extension="png",
        page=0,
        if_none_match=None,
    )
    output = open_image(rendered.body)
    assert alphas(output) == alphas(mixed)
    assert rgb(output, 24, 8)[0] == rgb(output, 24, 8)[1] == rgb(output, 24, 8)[2]
    assert rgb(output, 24, 8) != (0, 0, 255)


async def test_thumbnail_uses_the_derived_etag() -> None:
    image = Image.new("RGB", (180, 90), (200, 10, 10))
    harness = await make(image, [grayscale()], max_level=0)
    raw = await harness.images.thumbnail(
        WS, harness.tiff.id, edge=64, page=0, if_none_match=None
    )
    derived = await harness.images.thumbnail(
        WS, harness.virtual.id, edge=64, page=0, if_none_match=None
    )
    assert derived.etag != raw.etag
    thumb = open_image(derived.body)
    assert (
        rgb(thumb, thumb.width // 2, thumb.height // 2)[0]
        == rgb(thumb, thumb.width // 2, thumb.height // 2)[1]
    )
    cached = await harness.images.thumbnail(
        WS, harness.virtual.id, edge=64, page=0, if_none_match=derived.etag
    )
    assert cached.not_modified is True
    assert cached.etag == derived.etag


async def test_transparent_tile_skips_neighbor_fetches() -> None:
    blank = Image.new("RGBA", (512, 512), (0, 0, 0, 0))
    harness = await make(blank, [normalize(25)], max_level=1)
    rendered = await harness.images.tile(
        WS,
        harness.virtual.id,
        z=1,
        x=0,
        y=0,
        extension="png",
        page=0,
        if_none_match=None,
    )
    assert is_fully_transparent(rendered.body)
    assert harness.tiler.tiles == [(1, 0, 0)]


async def test_sub_halo_edge_tile_and_missing_neighbor_404_clamp_cleanly() -> None:
    # 270x270 sheet with tile_size=256: right/bottom tiles are only 14 px wide (< halo=35).
    narrow = Image.new("RGB", (270, 270))
    pixels: list[tuple[int, int, int]] = [
        (80 + (x * 140) // 270, 100 + (y * 100) // 270, 120)
        for y in range(270)
        for x in range(270)
    ]
    narrow.putdata(pixels)  # pyright: ignore[reportUnknownMemberType]
    steps = [normalize(35)]
    harness = await make(narrow, steps, max_level=1)

    left = await harness.images.tile(
        WS,
        harness.virtual.id,
        z=1,
        x=0,
        y=0,
        extension="png",
        page=0,
        if_none_match=None,
    )
    right = await harness.images.tile(
        WS,
        harness.virtual.id,
        z=1,
        x=1,
        y=0,
        extension="png",
        page=0,
        if_none_match=None,
    )
    stitched = Image.new("RGB", (270, 256))
    stitched.paste(open_image(left.body).convert("RGB"), (0, 0))
    stitched.paste(open_image(right.body).convert("RGB"), (256, 0))
    full = open_image(
        apply_raster_steps(
            encode_png(narrow),
            steps,
            IMAGE_TRANSFORMS_BY_KEY,
            width=270,
            height=270,
            scale=1.0,
        )
    ).crop((0, 0, 270, 256))
    diff, where = max_channel_diff(stitched, full)
    assert diff <= 2, f"sub-halo edge tile seam differed by {diff} at {where}"

    # When a neighbor tile 404s, tile rendering degrades gracefully via clamping.
    harness.tiler.missing_tiles.add((1, 1, 0))
    degraded = await harness.images.tile(
        WS,
        harness.virtual.id,
        z=1,
        x=0,
        y=0,
        extension="png",
        page=0,
        if_none_match=None,
    )
    assert open_image(degraded.body).size == (256, 256)


async def test_corrupt_tiler_bytes_map_to_422_not_500() -> None:
    viewer_access = WorkspaceAccess(
        actor=ActorContext(user_id=USER),
        workspace_id=WS,
        membership=WorkspaceMembership(
            workspace_id=WS, user_id=USER, role=WorkspaceRole.VIEWER
        ),
    )
    harness = await make(
        Image.new("RGB", (32, 32), (10, 20, 30)), [grayscale()], max_level=0
    )
    harness.tiler.corrupt_body = b"\x89PNG\r\n\x1a\nnot-actually-a-png"

    with pytest.raises(ImageProxyError) as tile_err:
        await harness.images.tile(
            WS,
            harness.virtual.id,
            z=0,
            x=0,
            y=0,
            extension="png",
            page=0,
            if_none_match=None,
        )
    assert tile_err.value.status == 422

    with pytest.raises(ImageProxyError) as win_err:
        await harness.images.read_window(
            viewer_access, harness.virtual.id, col=0, row=0, width=16, height=16, page=0
        )
    assert win_err.value.status == 422
