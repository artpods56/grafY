from __future__ import annotations

from math import isclose
from typing import cast

from grafy_core.artifacts import ArtifactObject, JsonObject
from grafy_core.artifacts.documents import TiffFile
from grafy_core.domain.identity import (
    ActorContext,
    WorkspaceAccess,
    WorkspaceMembership,
    WorkspaceRole,
)
from grafy_core.nodes.ports import Ref
from grafy_core.raster.transforms import (
    VirtualRaster,
    apply_raster_steps,
    derived_raster_digest,
)
from PIL import Image, ImageChops

from apps.api.tests.features.artifacts.raster_support import (
    IMAGE_TRANSFORMS_BY_KEY,
    PAGE_CRS,
    TIFF_SHA,
    USER,
    WS,
    encode_png,
    grayscale,
    is_fully_transparent,
    make,
    max_channel_diff,
    normalize,
    open_image,
)


async def test_read_window_crops_the_padded_transform_and_shifts_the_affine() -> None:
    viewer_access = WorkspaceAccess(
        actor=ActorContext(user_id=USER),
        workspace_id=WS,
        membership=WorkspaceMembership(
            workspace_id=WS, user_id=USER, role=WorkspaceRole.VIEWER
        ),
    )
    image = Image.new("RGB", (200, 120))
    pixels: list[tuple[int, int, int]] = [
        (40 + x, 80 + y // 2, 30) for y in range(120) for x in range(200)
    ]
    image.putdata(pixels)  # pyright: ignore[reportUnknownMemberType]
    steps = [normalize(25)]
    harness = await make(image, steps, max_level=0)
    window = await harness.images.read_window(
        viewer_access, harness.virtual.id, col=40, row=10, width=30, height=20, page=0
    )
    assert window.placement.col == 40
    assert window.placement.row == 10
    assert window.placement.width == 30
    assert window.placement.height == 20
    assert window.placement.crs == PAGE_CRS
    assert window.placement.affine == (
        2.0,
        0.0,
        2.0 * 40 + 1000.0,
        0.0,
        -2.0,
        -2.0 * 10 + 5000.0,
    )
    opened = open_image(window.body)
    assert opened.size == (30, 20)

    pad_left, pad_top = 25, 10
    pad_right, pad_bottom = 25, 25
    read_w = 30 + pad_left + pad_right
    read_h = 20 + pad_top + pad_bottom
    padded = image.crop(
        (40 - pad_left, 10 - pad_top, 40 - pad_left + read_w, 10 - pad_top + read_h)
    )
    expected = open_image(
        apply_raster_steps(
            encode_png(padded),
            steps,
            IMAGE_TRANSFORMS_BY_KEY,
            width=read_w,
            height=read_h,
            scale=1.0,
        )
    ).crop((pad_left, pad_top, pad_left + 30, pad_top + 20))
    diff, where = max_channel_diff(opened.convert("RGB"), expected.convert("RGB"))
    assert diff == 0, where
    assert harness.tiler.windows[-1][:4] == (
        40 - pad_left,
        10 - pad_top,
        read_w,
        read_h,
    )


async def test_open_run_tiff_page_exposes_the_root_and_derived_digest() -> None:
    image = Image.new("RGB", (48, 36), (10, 180, 30))
    steps = [grayscale()]
    harness = await make(image, steps, max_level=0)
    page = await harness.images.open_run_tiff_page(WS, harness.virtual.id, page=0)
    assert page.source_ref is not None
    assert page.source_ref.artifact_id == harness.tiff.id
    assert page.source_ref.artifact_type == "file.tiff"
    digest = derived_raster_digest(TIFF_SHA, steps, IMAGE_TRANSFORMS_BY_KEY)
    assert page.source_sha256 == digest
    assert page.source_sha256 != TIFF_SHA

    empty = VirtualRaster(
        source=Ref[TiffFile](
            artifact_id=harness.tiff.id,
            artifact_type="file.tiff",
            schema_version=1,
            content_hash=TIFF_SHA,
        ),
        steps=[],
    )
    empty_artifact = ArtifactObject(
        workspace_id=WS,
        artifact_type="image.virtual_raster",
        schema_version=1,
        content_type="application/json",
        inline_payload=cast(JsonObject, empty.model_dump(mode="json")),
    )
    async with harness.uow:
        await harness.uow.artifacts.add(empty_artifact)
        await harness.uow.commit()
    plain = await harness.images.open_run_tiff_page(WS, empty_artifact.id, page=0)
    assert plain.source_sha256 == TIFF_SHA
    assert plain.source_ref is not None
    assert plain.source_ref.artifact_id == harness.tiff.id


async def test_open_run_read_keeps_a_transparent_window_and_a_raw_thumbnail() -> None:
    blank = Image.new("RGBA", (32, 32), (255, 0, 0, 0))
    harness = await make(blank, [normalize(25)], max_level=0)
    page = await harness.images.open_run_tiff_page(WS, harness.virtual.id, page=0)
    body = await page.read(col=0, row=0, width=32, height=32)
    assert body == encode_png(blank)
    assert is_fully_transparent(body)

    mixed = Image.new("RGBA", (40, 20), (0, 0, 255, 255))
    for y in range(20):
        for x in range(20):
            mixed.putpixel((x, y), (255, 0, 0, 0))
    mixed_harness = await make(mixed, [grayscale()], max_level=0)
    mixed_page = await mixed_harness.images.open_run_tiff_page(
        WS, mixed_harness.virtual.id, page=0
    )
    assert mixed_page.read_thumbnail is not None
    thumb = await mixed_page.read_thumbnail(edge=64)
    assert thumb == mixed_harness.tiler.thumbnails[-1][1]
    opened = open_image(thumb)
    assert "A" in opened.getbands()
    corner = opened.getpixel((opened.width - 1, opened.height // 2))
    assert isinstance(corner, tuple)
    assert int(corner[2]) > 200
    assert int(corner[3]) == 255


async def test_large_window_splits_padded_read_and_keeps_full_halo() -> None:
    # A standard 1000x1000 detection window with halo=25 requires a 1050x1050
    # padded read (1,102,500 px > tiler's 1,000,000 px cap). The API must split
    # the padded read into <=1M sub-windows instead of dropping the halo.
    viewer_access = WorkspaceAccess(
        actor=ActorContext(user_id=USER),
        workspace_id=WS,
        membership=WorkspaceMembership(
            workspace_id=WS, user_id=USER, role=WorkspaceRole.VIEWER
        ),
    )
    side = 1080
    grad_x = Image.linear_gradient("L").resize((side, side), Image.Resampling.BILINEAR)
    grad_y = grad_x.transpose(Image.Transpose.ROTATE_90)
    image = Image.merge("RGB", (grad_x, grad_y, Image.new("L", (side, side), 90)))
    steps = [normalize(25)]
    harness = await make(image, steps, max_level=2)

    window = await harness.images.read_window(
        viewer_access,
        harness.virtual.id,
        col=40,
        row=40,
        width=1000,
        height=1000,
        page=0,
    )
    # Two abutting strips cover 1050x1050 while each stays <= 1,000,000 pixels.
    assert len(harness.tiler.windows) >= 2
    assert all(w * h <= 1_000_000 for _, _, w, h, _ in harness.tiler.windows)
    assert window.placement.col == 40
    assert window.placement.row == 40
    assert window.placement.width == 1000
    assert window.placement.height == 1000
    assert window.placement.affine == (
        2.0,
        0.0,
        2.0 * 40 + 1000.0,
        0.0,
        -2.0,
        -2.0 * 40 + 5000.0,
    )

    padded = image.crop((15, 15, 1065, 1065))
    expected = open_image(
        apply_raster_steps(
            encode_png(padded),
            steps,
            IMAGE_TRANSFORMS_BY_KEY,
            width=1050,
            height=1050,
            scale=1.0,
        )
    ).crop((25, 25, 1025, 1025))
    actual = open_image(window.body).convert("RGB")
    assert actual.size == (1000, 1000)
    diff_extrema = ImageChops.difference(actual, expected.convert("RGB")).getextrema()
    max_diff = max(
        high
        for pair in cast(tuple[tuple[int, int], ...], diff_extrema)
        for _, high in (pair,)
    )
    assert max_diff == 0, f"split padded window differed by {max_diff}"


async def test_rotated_affine_shifts_cross_terms_accurately() -> None:
    viewer_access = WorkspaceAccess(
        actor=ActorContext(user_id=USER),
        workspace_id=WS,
        membership=WorkspaceMembership(
            workspace_id=WS, user_id=USER, role=WorkspaceRole.VIEWER
        ),
    )
    rotated = (2.0, 0.5, 1000.0, -0.3, -2.0, 5000.0)
    image = Image.new("RGB", (160, 120), (140, 140, 140))
    harness = await make(image, [normalize(25)], max_level=0)
    harness.tiler.page_affine = rotated
    window = await harness.images.read_window(
        viewer_access, harness.virtual.id, col=40, row=30, width=30, height=20, page=0
    )
    a, b, c, d, e, f = rotated
    expected_affine = (a, b, a * 40 + b * 30 + c, d, e, d * 40 + e * 30 + f)
    assert window.placement.affine is not None
    assert all(
        isclose(got, want, abs_tol=1e-9)
        for got, want in zip(window.placement.affine, expected_affine, strict=True)
    )


async def test_run_reads_large_raw_detector_window_as_lossless_strips() -> None:
    grad = Image.linear_gradient("L").resize((2100, 2100))
    image = Image.merge("RGB", (grad, grad.transpose(Image.Transpose.ROTATE_90), grad))
    harness = await make(image, [], max_level=2)
    page = await harness.images.open_run_tiff_page(WS, harness.tiff.id, page=0)
    harness.tiler.windows.clear()
    png = await page.read(col=17, row=19, width=2048, height=2048)
    assert len(harness.tiler.windows) == 5
    assert all(w * h <= 1_000_000 for _, _, w, h, _ in harness.tiler.windows)
    expected = image.crop((17, 19, 2065, 2067))
    assert (
        ImageChops.difference(open_image(png).convert("RGB"), expected).getbbox()
        is None
    )
