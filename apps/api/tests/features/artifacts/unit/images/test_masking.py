from __future__ import annotations

from grafy_api.ports.tiler import ImageInfoResponse
from grafy_core.domain.identity import (
    ActorContext,
    WorkspaceAccess,
    WorkspaceMembership,
    WorkspaceRole,
)
from PIL import Image

from apps.api.tests.features.artifacts.raster_support import (
    MASK_CRS,
    MASK_FILL,
    USER,
    WS,
    alphas,
    assert_close_sequence,
    grayscale,
    make_masked,
    normalize,
    open_image,
    rgba,
)


async def test_masked_info_and_disjoint_display_tile_skip_tiler() -> None:
    harness = await make_masked(
        Image.new("RGB", (512, 512), (10, 200, 30)),
        max_level=1,
        tile_format="jpg",
    )
    info = await harness.images.info(WS, harness.virtual.id, page=0, if_none_match=None)
    parsed = ImageInfoResponse.model_validate_json(info.body)
    assert parsed.has_alpha is True
    assert parsed.tile_format == "png"

    rendered = await harness.images.tile(
        WS,
        harness.virtual.id,
        z=1,
        x=1,
        y=0,
        extension="png",
        page=0,
        if_none_match=None,
    )
    opened = open_image(rendered.body)
    assert opened.mode == "RGBA"
    assert set(alphas(opened)) == {0}
    assert rgba(opened, 0, 0) == (*MASK_FILL, 0)
    assert harness.tiler.tiles == []


async def test_masked_display_tiles_preserve_interior_and_boundary_pixels() -> None:
    boundary = await make_masked(
        Image.new("RGB", (512, 512), (10, 200, 30)), max_level=1
    )
    boundary_tile = await boundary.images.tile(
        WS,
        boundary.virtual.id,
        z=1,
        x=0,
        y=0,
        extension="png",
        page=0,
        if_none_match=None,
    )
    opened = open_image(boundary_tile.body)
    assert rgba(opened, 150, 150) == (10, 200, 30, 255)
    assert rgba(opened, 10, 10) == (*MASK_FILL, 0)

    interior = await make_masked(
        Image.new("RGB", (512, 512), (10, 200, 30)),
        pixel_bounds=(0.0, 0.0, 512.0, 512.0),
        max_level=1,
    )
    interior_tile = await interior.images.tile(
        WS,
        interior.virtual.id,
        z=1,
        x=0,
        y=0,
        extension="png",
        page=0,
        if_none_match=None,
    )
    opened_interior = open_image(interior_tile.body)
    assert rgba(opened_interior, 128, 128) == (10, 200, 30, 255)
    assert "A" not in opened_interior.getbands() or set(alphas(opened_interior)) == {
        255
    }


async def test_masked_thumbnail_returns_rgba_with_transparent_outside() -> None:
    harness = await make_masked(Image.new("RGB", (512, 512), (10, 200, 30)))
    read = await harness.images.thumbnail(
        WS, harness.virtual.id, edge=256, page=0, if_none_match=None
    )
    opened = open_image(read.body)
    assert opened.mode == "RGBA"
    assert opened.size == (256, 256)
    assert rgba(opened, 75, 75) == (10, 200, 30, 255)
    assert rgba(opened, 25, 25) == (*MASK_FILL, 0)


async def test_disjoint_native_window_skips_reads_and_shifts_placement() -> None:
    viewer_access = WorkspaceAccess(
        actor=ActorContext(user_id=USER),
        workspace_id=WS,
        membership=WorkspaceMembership(
            workspace_id=WS, user_id=USER, role=WorkspaceRole.VIEWER
        ),
    )
    harness = await make_masked(
        Image.new("RGB", (512, 512), (10, 200, 30)), steps=[grayscale()]
    )
    window = await harness.images.read_window(
        viewer_access,
        harness.virtual.id,
        col=300,
        row=300,
        width=20,
        height=20,
        page=0,
    )
    opened = open_image(window.body)
    assert opened.size == (20, 20)
    assert set(alphas(opened)) == {0}
    assert rgba(opened, 10, 10) == (*MASK_FILL, 0)
    assert window.placement.col == 300
    assert window.placement.row == 300
    assert window.placement.width == 20
    assert window.placement.height == 20
    assert window.placement.crs == MASK_CRS
    assert_close_sequence(
        window.placement.affine,
        (
            1.0 / 512,
            0.0,
            10.0 + 300.0 / 512,
            0.0,
            -1.0 / 512,
            41.0 - 300.0 / 512,
        ),
    )
    # Mask compilation may cache one origin read, but the disjoint request
    # itself must not cause another tiler read.
    assert [call[:4] for call in harness.tiler.windows] == [(0, 0, 1, 1)]


async def test_boundary_native_window_applies_preprocess_before_mask() -> None:
    viewer_access = WorkspaceAccess(
        actor=ActorContext(user_id=USER),
        workspace_id=WS,
        membership=WorkspaceMembership(
            workspace_id=WS, user_id=USER, role=WorkspaceRole.VIEWER
        ),
    )
    harness = await make_masked(
        Image.new("RGB", (512, 512), (10, 200, 30)),
        steps=[normalize(25), grayscale()],
        pixel_bounds=(50.0, 30.0, 100.0, 80.0),
    )
    window = await harness.images.read_window(
        viewer_access,
        harness.virtual.id,
        col=40,
        row=20,
        width=30,
        height=20,
        page=0,
    )
    opened = open_image(window.body)
    assert opened.size == (30, 20)
    # Source (55, 35) is inside the mask and has been normalized and grayed.
    assert rgba(opened, 15, 15) == (235, 235, 235, 255)
    # Source (45, 25) is outside and retains the fill RGB with zero alpha.
    assert rgba(opened, 5, 5) == (*MASK_FILL, 0)


async def test_open_run_tiff_page_wires_window_is_empty() -> None:
    harness = await make_masked(Image.new("RGB", (512, 512), (10, 200, 30)))
    page = await harness.images.open_run_tiff_page(WS, harness.virtual.id, page=0)
    assert page.window_is_empty is not None
    reads_before_checks = len(harness.tiler.windows)

    assert page.window_is_empty(col=300, row=300, width=20, height=20) is True
    assert page.window_is_empty(col=90, row=90, width=20, height=20) is False
    assert page.window_is_empty(col=120, row=120, width=20, height=20) is False
    assert len(harness.tiler.windows) == reads_before_checks


async def test_masked_png_reads_jpeg_center_and_all_filter_neighbors() -> None:
    harness = await make_masked(
        Image.new("RGB", (768, 768), "blue"),
        tile_format="jpg",
        max_level=2,
        pixel_bounds=(300, 300, 500, 500),
        steps=[normalize(25)],
    )

    tile = await harness.images.tile(
        WS,
        harness.virtual.id,
        page=0,
        z=2,
        x=1,
        y=1,
        extension="png",
        if_none_match=None,
    )

    assert tile.content_type == "image/png"
    assert tile.body.startswith(b"\x89PNG")
    assert sorted(harness.tiler.tiles) == [
        (2, x, y) for x in range(3) for y in range(3)
    ]


async def test_unmodified_interior_preserves_the_jpeg_content_type() -> None:
    harness = await make_masked(
        Image.new("RGB", (768, 768), "blue"),
        tile_format="jpg",
        max_level=2,
        pixel_bounds=(10, 10, 750, 750),
    )

    tile = await harness.images.tile(
        WS,
        harness.virtual.id,
        page=0,
        z=2,
        x=1,
        y=1,
        extension="png",
        if_none_match=None,
    )

    assert tile.content_type == "image/jpeg"
    assert tile.body.startswith(b"\xff\xd8")
