"""Source views: real decoded pixels for rasters and PDFs, a pixel-faithful stand-in
for the tiler on TIFFs (the tiler's own window reads are tested in ``apps/tiler``).
"""

import asyncio
from collections.abc import Awaitable
from datetime import UTC, datetime
from io import BytesIO
from typing import cast
from uuid import UUID, uuid4

import pytest
from grafy_api.features.artifacts.images.service import ArtifactImageService
from grafy_api.features.artifacts.source import decoding as source_decoding
from grafy_api.features.artifacts.source.contracts import (
    MAX_REGION_PIXELS,
    SourceRegionResponse,
    SourceView,
)
from grafy_api.features.artifacts.source.service import ArtifactSourceViewService
from grafy_api.ports.tiler import ImageProxyError
from grafy_core.artifacts import ArtifactObject
from grafy_core.domain.identity import (
    ActorContext,
    CapabilityDeniedError,
    WorkspaceAccess,
    WorkspaceMembership,
    WorkspaceRole,
)
from grafy_core.ports.storage import FileStoragePort
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_testkit.api.pixel_tiler import GEO_AFFINE, GEO_BOUNDS, GEO_CRS, PixelTiler
from PIL import Image, ImageChops

WS = UUID(int=1)
OTHER_WS = UUID(int=2)
USER = UUID(int=9)


def encoded(image: Image.Image, format: str, **options: object) -> bytes:
    buffer = BytesIO()
    image.save(buffer, format=format, **options)
    return buffer.getvalue()


def gradient(width: int, height: int) -> Image.Image:
    """Every pixel differs from its neighbours, so a one-pixel shift is detected."""
    image = Image.new("RGB", (width, height))
    image.putdata(  # pyright: ignore[reportUnknownMemberType]
        [
            ((x * 7) % 256, (y * 13) % 256, (x + y * 3) % 256)
            for y in range(height)
            for x in range(width)
        ]
    )
    return image


def near(pixel: object, expected: tuple[int, int, int]) -> bool:
    """PDF pages hold JPEG samples, so a flat color is close, not exact."""
    return all(abs(a - b) <= 12 for a, b in zip(cast(tuple[int, ...], pixel), expected))


def decoded(body: bytes) -> Image.Image:
    image = Image.open(BytesIO(body))
    image.load()  # pyright: ignore[reportUnknownMemberType]
    return image


def same_pixels(left: Image.Image, right: Image.Image) -> bool:
    return (
        left.size == right.size
        and ImageChops.difference(left.convert("RGB"), right.convert("RGB")).getbbox()
        is None
    )


class FakeStorage:
    def __init__(self, content: bytes) -> None:
        self.content = content
        self.load_calls = 0
        self.entered = asyncio.Event()
        self.gate: asyncio.Event | None = None

    async def load(self, bucket: str, path: str) -> BytesIO:
        self.load_calls += 1
        self.entered.set()
        if self.gate is not None:
            await self.gate.wait()
        return BytesIO(self.content)


class Harness:
    def __init__(
        self,
        service: ArtifactSourceViewService,
        storage: FakeStorage,
        tiler: PixelTiler,
        artifact: ArtifactObject,
    ) -> None:
        self.service = service
        self.storage = storage
        self.tiler = tiler
        self.artifact = artifact
        self.viewer = WorkspaceAccess(
            actor=ActorContext(user_id=USER),
            workspace_id=WS,
            membership=WorkspaceMembership(
                workspace_id=WS, user_id=USER, role=WorkspaceRole.VIEWER
            ),
        )

    async def region(
        self,
        x: int,
        y: int,
        width: int,
        height: int,
        *,
        page: int = 0,
        max_edge: int = 1024,
        caller: WorkspaceAccess | None = None,
    ) -> SourceView:
        return await self.service.region(
            caller or self.viewer,
            self.artifact.id,
            page=page,
            region=SourceRegionResponse(x=x, y=y, width=width, height=height),
            max_edge=max_edge,
        )

    async def overview(self, *, page: int = 0, max_edge: int = 1024) -> SourceView:
        return await self.service.overview(
            self.viewer, self.artifact.id, page=page, max_edge=max_edge
        )


async def make_harness(
    content: bytes,
    content_type: str,
    *,
    tiler_picture: Image.Image | None = None,
    georeferenced: bool = False,
    concurrent_views: int = 2,
    workspace_id: UUID = WS,
) -> Harness:
    uow = InMemoryUnitOfWork()
    artifact = ArtifactObject(
        workspace_id=workspace_id,
        artifact_type="file.image",
        schema_version=1,
        content_type=content_type,
        bucket="bucket",
        object_key="workspace/file",
        sha256="c" * 64,
        byte_size=len(content),
    )
    async with uow:
        await uow.artifacts.add(artifact)
        await uow.commit()
    storage = FakeStorage(content)
    tiler = PixelTiler(
        tiler_picture or Image.new("RGB", (8, 8)), georeferenced=georeferenced
    )
    service = ArtifactSourceViewService(
        uow,
        cast(FileStoragePort, storage),
        cast(ArtifactImageService, tiler),
        concurrent_views=concurrent_views,
    )
    return Harness(service, storage, tiler, artifact)


async def png_harness(width: int = 1200, height: int = 900) -> Harness:
    return await make_harness(encoded(gradient(width, height), "PNG"), "image/png")


async def status_of(call: Awaitable[object]) -> int:
    with pytest.raises(ImageProxyError) as exc_info:
        await call
    return exc_info.value.status


# --- rasters ---


async def test_changed_source_size_is_refused_before_decoding() -> None:
    harness = await png_harness(8, 8)
    harness.storage.content += b"extra"
    assert await status_of(harness.region(0, 0, 1, 1)) == 409


async def test_raster_region_is_the_exact_source_pixels() -> None:
    harness = await png_harness()
    view = await harness.region(300, 200, 64, 48)
    assert same_pixels(
        decoded(view.png), gradient(1200, 900).crop((300, 200, 364, 248))
    )
    meta = view.meta
    assert (meta.region.x, meta.region.y) == (300, 200)
    assert (meta.output_width, meta.output_height) == (64, 48)
    assert meta.scale == 1.0
    assert (meta.source_width, meta.source_height) == (1200, 900)
    assert meta.source_kind == "raster"
    assert meta.artifact_id == harness.artifact.id
    assert meta.placement is None


async def test_raster_region_touching_the_last_pixel_is_allowed() -> None:
    harness = await png_harness(100, 80)
    view = await harness.region(99, 79, 1, 1)
    assert decoded(view.png).getpixel((0, 0)) == gradient(100, 80).getpixel((99, 79))


@pytest.mark.parametrize(
    ("x", "y", "width", "height"),
    [(1100, 0, 101, 10), (0, 890, 10, 11), (1200, 0, 1, 1)],
)
async def test_raster_region_outside_the_page_is_refused_not_clipped(
    x: int, y: int, width: int, height: int
) -> None:
    harness = await png_harness()
    assert await status_of(harness.region(x, y, width, height)) == 422


async def test_region_over_the_pixel_budget_is_413_before_any_read() -> None:
    harness = await png_harness()
    assert await status_of(harness.region(0, 0, 1001, 1000)) == 413
    assert harness.storage.load_calls == 0
    assert MAX_REGION_PIXELS == 1_000_000


async def test_region_larger_than_the_output_edge_is_shrunk_with_its_scale() -> None:
    harness = await png_harness()
    view = await harness.region(0, 0, 1000, 500, max_edge=500)
    picture = decoded(view.png)
    assert picture.size == (500, 250)
    assert view.meta.scale == 0.5
    assert (view.meta.output_width, view.meta.output_height) == (500, 250)
    assert (view.meta.region.width, view.meta.region.height) == (1000, 500)


async def test_a_picture_is_never_enlarged() -> None:
    harness = await png_harness(100, 50)
    view = await harness.overview(max_edge=1024)
    assert decoded(view.png).size == (100, 50)
    assert view.meta.scale == 1.0


async def test_overview_covers_the_whole_page_within_the_budget() -> None:
    harness = await png_harness()
    view = await harness.overview(max_edge=300)
    assert decoded(view.png).size == (300, 225)
    assert (view.meta.region.x, view.meta.region.y) == (0, 0)
    assert (view.meta.region.width, view.meta.region.height) == (1200, 900)
    assert view.meta.scale == 0.25


@pytest.mark.parametrize("max_edge", [63, 1025])
async def test_output_edge_is_bounded(max_edge: int) -> None:
    harness = await png_harness()
    assert await status_of(harness.overview(max_edge=max_edge)) == 422
    assert await status_of(harness.region(0, 0, 10, 10, max_edge=max_edge)) == 422


async def test_raster_coordinates_are_upright_after_exif_orientation() -> None:
    source = gradient(400, 200)
    exif = Image.Exif()
    exif[0x0112] = 6  # stored sideways; displayed rotated 90 degrees clockwise
    harness = await make_harness(encoded(source, "PNG", exif=exif), "image/png")
    info = await harness.service.info(harness.viewer, harness.artifact.id, page=0)
    assert (info.width, info.height) == (200, 400)
    upright = source.transpose(Image.Transpose.ROTATE_270)
    view = await harness.region(20, 300, 50, 40)
    assert same_pixels(decoded(view.png), upright.crop((20, 300, 70, 340)))


async def test_raster_info_reports_the_pixel_space_and_limits() -> None:
    harness = await png_harness()
    info = await harness.service.info(harness.viewer, harness.artifact.id, page=0)
    assert (info.source_kind, info.page_count) == ("raster", 1)
    assert (info.width, info.height) == (1200, 900)
    assert info.max_region_pixels == MAX_REGION_PIXELS
    assert info.max_output_edge == 1024
    assert info.georeferenced is False


async def test_transparency_and_sixteen_bit_samples_survive() -> None:
    clear = await make_harness(
        encoded(Image.new("RGBA", (64, 64), (255, 0, 0, 0)), "PNG"), "image/png"
    )
    assert decoded((await clear.region(0, 0, 8, 8)).png).getpixel((1, 1))[3] == 0  # pyright: ignore[reportIndexIssue, reportOptionalSubscript]
    deep = await make_harness(
        encoded(Image.new("I;16", (64, 64), 16_384), "PNG"), "image/png"
    )
    gray = decoded((await deep.region(0, 0, 8, 8)).png).convert("L")
    assert 40 < gray.getpixel((1, 1)) < 90  # pyright: ignore[reportOperatorIssue]


async def test_palette_image_keeps_its_colors() -> None:
    palette = gradient(32, 32).quantize(colors=16)
    harness = await make_harness(encoded(palette, "PNG"), "image/png")
    view = await harness.region(4, 4, 8, 8)
    assert same_pixels(decoded(view.png), palette.convert("RGB").crop((4, 4, 12, 12)))


async def test_raster_has_no_second_page() -> None:
    harness = await png_harness()
    assert await status_of(harness.overview(page=1)) == 404
    assert await status_of(harness.region(0, 0, 4, 4, page=1)) == 404


async def test_raster_pixel_limit_is_413(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(source_decoding, "MAX_SOURCE_PIXELS", 100)
    harness = await png_harness(20, 20)
    assert await status_of(harness.overview()) == 413
    assert await status_of(harness.region(0, 0, 2, 2)) == 413


async def test_unreadable_image_is_422() -> None:
    harness = await make_harness(b"not an image", "image/png")
    assert await status_of(harness.overview()) == 422


@pytest.mark.parametrize("content_type", ["text/csv", "image/svg+xml"])
async def test_unsupported_type_is_415(content_type: str) -> None:
    harness = await make_harness(b"a,b", content_type)
    assert await status_of(harness.overview()) == 415
    assert await status_of(harness.region(0, 0, 1, 1)) == 415


# --- scoping and limits ---


async def test_other_workspace_artifact_is_404() -> None:
    harness = await png_harness()
    outsider = WorkspaceAccess(
        actor=ActorContext(user_id=USER),
        workspace_id=OTHER_WS,
        membership=WorkspaceMembership(
            workspace_id=OTHER_WS, user_id=USER, role=WorkspaceRole.VIEWER
        ),
    )
    assert (
        await status_of(
            harness.service.overview(
                outsider, harness.artifact.id, page=0, max_edge=256
            )
        )
        == 404
    )
    assert harness.storage.load_calls == 0


async def test_unknown_artifact_is_404() -> None:
    harness = await png_harness()
    call = harness.service.info(harness.viewer, uuid4(), page=0)
    assert await status_of(call) == 404


async def test_view_artifacts_capability_is_required() -> None:
    harness = await png_harness()
    revoked = WorkspaceAccess(
        actor=ActorContext(user_id=USER),
        workspace_id=WS,
        membership=WorkspaceMembership(
            workspace_id=WS,
            user_id=USER,
            role=WorkspaceRole.VIEWER,
            revoked_at=datetime.now(UTC),
        ),
    )
    with pytest.raises(CapabilityDeniedError):
        await harness.service.overview(
            revoked, harness.artifact.id, page=0, max_edge=256
        )
    assert harness.storage.load_calls == 0


async def test_decodes_are_limited_to_the_configured_concurrency() -> None:
    content = encoded(gradient(64, 64), "PNG")
    harness = await make_harness(content, "image/png", concurrent_views=1)
    harness.storage.gate = asyncio.Event()
    first = asyncio.create_task(harness.overview())
    await harness.storage.entered.wait()
    second = asyncio.create_task(harness.overview())
    for _ in range(5):
        await asyncio.sleep(0)
    assert harness.storage.load_calls == 1
    harness.storage.gate.set()
    await asyncio.gather(first, second)
    assert harness.storage.load_calls == 2


# --- PDF ---


def two_color_pdf(width: int, height: int, pages: int = 2) -> bytes:
    """Left half red, right half blue, so a mirrored or shifted crop shows."""
    page = Image.new("RGB", (width, height), (0, 0, 255))
    page.paste((255, 0, 0), (0, 0, width // 2, height))
    return encoded(
        page,
        "PDF",
        save_all=True,
        append_images=[page.copy() for _ in range(pages - 1)],
    )


async def pdf_harness(width: int = 61, height: int = 83) -> Harness:
    return await make_harness(two_color_pdf(width, height), "application/pdf")


async def test_pdf_info_matches_the_pixels_a_crop_can_reach() -> None:
    harness = await pdf_harness()
    info = await harness.service.info(harness.viewer, harness.artifact.id, page=1)
    assert (info.source_kind, info.page_count, info.page) == ("pdf", 2, 1)
    assert (info.width, info.height) == (122, 166)
    last = await harness.region(info.width - 1, info.height - 1, 1, 1, page=1)
    assert (last.meta.source_width, last.meta.source_height) == (122, 166)
    assert await status_of(harness.region(info.width, 0, 1, 1)) == 422


async def test_pdf_region_shows_the_right_side_of_the_page() -> None:
    harness = await pdf_harness()
    left = decoded((await harness.region(2, 2, 20, 20)).png).convert("RGB")
    right = decoded((await harness.region(100, 2, 20, 20)).png).convert("RGB")
    assert near(left.getpixel((5, 5)), (255, 0, 0))
    assert near(right.getpixel((5, 5)), (0, 0, 255))


async def test_pdf_overview_is_the_whole_page_within_the_budget() -> None:
    harness = await pdf_harness(200, 300)
    view = await harness.overview(max_edge=150)
    picture = decoded(view.png)
    assert max(picture.size) == 150
    assert (view.meta.source_width, view.meta.source_height) == (400, 600)
    assert (view.meta.region.width, view.meta.region.height) == (400, 600)
    assert view.meta.scale == 0.25
    assert near(picture.convert("RGB").getpixel((10, 10)), (255, 0, 0))
    assert near(picture.convert("RGB").getpixel((picture.width - 10, 10)), (0, 0, 255))


async def test_pdf_page_out_of_range_is_404() -> None:
    harness = await pdf_harness()
    assert await status_of(harness.overview(page=2)) == 404
    assert await status_of(harness.region(0, 0, 4, 4, page=2)) == 404


async def test_unreadable_pdf_is_422() -> None:
    harness = await make_harness(b"%PDF-1.4 not really", "application/pdf")
    assert await status_of(harness.overview()) == 422


# --- TIFF through the tiler ---


async def tiff_harness(*, georeferenced: bool = False) -> Harness:
    return await make_harness(
        b"unused",
        "image/tiff",
        tiler_picture=gradient(3000, 2000),
        georeferenced=georeferenced,
    )


async def test_tiff_region_is_read_natively_with_its_placement() -> None:
    harness = await tiff_harness(georeferenced=True)
    view = await harness.region(1500, 1000, 200, 100)
    assert harness.tiler.windows == [(1500, 1000, 200, 100)]
    assert same_pixels(
        decoded(view.png), gradient(3000, 2000).crop((1500, 1000, 1700, 1100))
    )
    meta = view.meta
    assert meta.source_kind == "tiff"
    assert (meta.source_width, meta.source_height, meta.page_count) == (3000, 2000, 2)
    assert meta.scale == 1.0
    assert meta.georeferenced is True
    assert meta.bounds_wgs84 == GEO_BOUNDS
    assert meta.placement is not None
    assert meta.placement.crs == GEO_CRS
    assert meta.placement.affine == GEO_AFFINE
    assert harness.storage.load_calls == 0


async def test_tiff_overview_reads_the_thumbnail_not_the_scan() -> None:
    harness = await tiff_harness()
    view = await harness.overview(max_edge=500)
    assert harness.tiler.thumbnails == [512]
    assert harness.tiler.windows == []
    picture = decoded(view.png)
    assert picture.size == (500, 333)
    assert (view.meta.region.width, view.meta.region.height) == (3000, 2000)
    assert view.meta.scale == pytest.approx(500 / 3000)  # pyright: ignore[reportUnknownMemberType]
    assert view.meta.placement is None


async def test_tiff_region_is_checked_before_the_tiler_is_asked() -> None:
    harness = await tiff_harness()
    assert await status_of(harness.region(2900, 0, 200, 10)) == 422
    assert await status_of(harness.region(0, 0, 1001, 1000)) == 413
    assert harness.tiler.windows == []


async def test_tiff_page_beyond_the_file_is_404() -> None:
    harness = await tiff_harness()
    assert await status_of(harness.region(0, 0, 4, 4, page=2)) == 404


async def test_tiler_failures_keep_their_status() -> None:
    harness = await tiff_harness()
    harness.tiler.failure = ImageProxyError(503, "Tiler is busy", retry_after="2")
    assert await status_of(harness.region(0, 0, 4, 4)) == 503
    assert await status_of(harness.overview()) == 503
