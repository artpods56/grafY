"""Artifact image, thumbnail, and source-view behavior for virtual rasters."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from io import BytesIO
from math import isclose
from typing import Any, cast
from uuid import UUID

import pytest
from PIL import Image, ImageChops, ImageDraw
from pydantic import BaseModel, HttpUrl, SecretStr

from grafy_api.artifacts.images import (
    ArtifactImageService,
    ImageProxyError,
    TiffSource,
    TileExtension,
    TilerImage,
    TilerPort,
    TilerWindow,
    WindowPlacement,
)
from grafy_api.artifacts.models import ImageInfoResponse, SourceRegionResponse
from grafy_api.artifacts.source_views import ArtifactSourceViewService
from grafy_api.artifacts.thumbnails import ArtifactThumbnailService
from grafy_api.renders.service import content_kind_of
from grafy_core.artifacts import ArtifactObject, JsonObject
from grafy_core.declared_values import note_declaration
from grafy_core.documents import TiffFile
from grafy_core.domain.identity import (
    ActorContext,
    WorkspaceAccess,
    WorkspaceMembership,
    WorkspaceRole,
)
from grafy_core.node_context import UserFacingNodeError
from grafy_core.node_ports import Ref
from grafy_core.ports.storage import FileStoragePort
from grafy_core.raster_transforms import (
    VIRTUAL_RASTER,
    RasterTransform,
    RasterTransformStep,
    VirtualRaster,
    apply_raster_steps,
    derived_raster_digest,
)
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_plugin_map_toponyms.tiff_scan import (
    _is_fully_transparent,  # pyright: ignore[reportPrivateUsage]
)
from grafy_shared.config.tiler import TilerConfig

# See plugins/image/tests/test_preprocess.py: the image plugin's node body
# needs VirtualRaster noted before import.
note_declaration(VirtualRaster, VIRTUAL_RASTER.key)

from grafy_plugin_image.transforms import (  # noqa: E402
    IMAGE_TRANSFORMS_BY_KEY,
    GrayscaleConfig,
    NormalizeBackgroundConfig,
)
from grafy_plugin_gis.mask import (  # noqa: E402
    PolygonMaskConfig,
    PolygonMaskTransform,
)

WS = UUID(int=1)
USER = UUID(int=9)
PAGE_AFFINE = (2.0, 0.0, 1000.0, 0.0, -2.0, 5000.0)
PAGE_CRS = "EPSG:2180"
TIFF_SHA = "a" * 64


def _png(image: Image.Image) -> bytes:
    buffer = BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def _open(data: bytes) -> Image.Image:
    image = Image.open(BytesIO(data))
    image.load()  # pyright: ignore[reportUnknownMemberType]
    return image


def _rgb(image: Image.Image, x: int, y: int) -> tuple[int, int, int]:
    pixel = image.convert("RGB").getpixel((x, y))
    assert isinstance(pixel, tuple)
    return int(pixel[0]), int(pixel[1]), int(pixel[2])


def _max_channel_diff(
    left: Image.Image, right: Image.Image
) -> tuple[int, tuple[int, int] | None]:
    assert left.size == right.size
    left_rgb = left.convert("RGB")
    right_rgb = right.convert("RGB")
    worst = 0
    where: tuple[int, int] | None = None
    for y in range(left_rgb.height):
        for x in range(left_rgb.width):
            delta = max(
                abs(channel_left - channel_right)
                for channel_left, channel_right in zip(
                    _rgb(left_rgb, x, y), _rgb(right_rgb, x, y), strict=True
                )
            )
            if delta > worst:
                worst = delta
                where = (x, y)
    return worst, where


def _alphas(image: Image.Image) -> list[int]:
    band = image.getchannel("A")
    values: list[int] = []
    for y in range(band.height):
        for x in range(band.width):
            pixel = band.getpixel((x, y))
            assert isinstance(pixel, int)
            values.append(pixel)
    return values


def _step(transform_id: str, config: BaseModel) -> RasterTransformStep:
    dumped = config.model_dump(mode="json")
    assert isinstance(dumped, dict)
    return RasterTransformStep(
        transform_id=transform_id,
        version=1,
        config=cast(JsonObject, dumped),
    )


def _normalize(radius: int = 35) -> RasterTransformStep:
    return _step(
        "image.normalize_background",
        NormalizeBackgroundConfig(radius_px=radius, target_background=235),
    )


def _grayscale() -> RasterTransformStep:
    return _step("image.grayscale", GrayscaleConfig())


def _access() -> WorkspaceAccess:
    return WorkspaceAccess(
        actor=ActorContext(user_id=USER),
        workspace_id=WS,
        membership=WorkspaceMembership(
            workspace_id=WS, user_id=USER, role=WorkspaceRole.VIEWER
        ),
    )


def _tiler_config() -> TilerConfig:
    return TilerConfig(
        _env_file=None,  # pyright: ignore[reportCallIssue]
        tiler_url=HttpUrl("http://tiler:8100"),
        tiler_shared_key=SecretStr("test-key-" * 8),
    )


def _sheet() -> Image.Image:
    width, height = 512, 512
    pixels: list[tuple[int, int, int]] = []
    for y in range(height):
        for x in range(width):
            illum = int(60 + (x / (width - 1)) * 180)
            tilt = int((y / (height - 1) - 0.5) * 30)
            level = max(0, min(255, illum + tilt))
            pixels.append((level, max(0, level - 6), max(0, level - 12)))
    image = Image.new("RGB", (width, height))
    image.putdata(pixels)  # pyright: ignore[reportUnknownMemberType]
    draw = ImageDraw.Draw(image)
    draw.line([(180, 0), (320, height - 1)], fill=(8, 8, 8), width=4)
    draw.line([(256, 0), (256, height - 1)], fill=(0, 0, 0), width=2)
    return image


class CanvasTiler:
    """Crops one Pillow image the way the storage tiler crops a TIFF."""

    def __init__(
        self,
        image: Image.Image,
        *,
        max_level: int,
        page_affine: tuple[float, float, float, float, float, float] = PAGE_AFFINE,
    ) -> None:
        self.image = image
        self.max_level = max_level
        self.tile_size = 256
        self.page_affine = page_affine
        self.tiles: list[tuple[int, int, int]] = []
        self.missing_tiles: set[tuple[int, int, int]] = set()
        self.corrupt_body: bytes | None = None
        self.windows: list[tuple[int, int, int, int, bytes]] = []
        self.thumbnails: list[tuple[int, bytes]] = []
        self.closed = False

    def _info(self) -> ImageInfoResponse:
        return ImageInfoResponse(
            width=self.image.width,
            height=self.image.height,
            page_count=1,
            has_alpha="A" in self.image.getbands(),
            tile_size=256,
            min_level=0,
            max_level=self.max_level,
            tile_format="png",
            georeferenced=True,
            bounds_wgs84=(10.0, 40.0, 11.0, 41.0),
        )

    def _affine(
        self, col: int, row: int
    ) -> tuple[float, float, float, float, float, float]:
        a, b, c, d, e, f = self.page_affine
        return (a, b, a * col + b * row + c, d, e, d * col + e * row + f)

    async def info(self, source: TiffSource) -> ImageInfoResponse:
        del source
        return self._info()

    async def tile(
        self,
        source: TiffSource,
        *,
        z: int,
        x: int,
        y: int,
        extension: TileExtension,
    ) -> TilerImage:
        del source, extension
        self.tiles.append((z, x, y))
        if (z, x, y) in self.missing_tiles:
            raise ImageProxyError(404, "Tile not found")
        if self.corrupt_body is not None:
            return TilerImage(self.corrupt_body, "image/png")
        downsample = 1 << max(0, self.max_level - z)
        level = self.image
        if downsample != 1:
            level = self.image.resize(
                (
                    max(1, -(-self.image.width // downsample)),
                    max(1, -(-self.image.height // downsample)),
                ),
                Image.Resampling.NEAREST,
            )
        col = x * self.tile_size
        row = y * self.tile_size
        crop = level.crop(
            (
                col,
                row,
                min(level.width, col + self.tile_size),
                min(level.height, row + self.tile_size),
            )
        )
        return TilerImage(_png(crop), "image/png")

    async def geo_tile(
        self,
        source: TiffSource,
        *,
        z: int,
        x: int,
        y: int,
        extension: TileExtension,
    ) -> TilerImage:
        del source, z, x, y, extension
        raise AssertionError("geo tiles are not part of this fixture")

    async def geo_mosaic_tile(
        self,
        sources: Sequence[TiffSource],
        *,
        z: int,
        x: int,
        y: int,
        extension: TileExtension,
    ) -> TilerImage:
        del sources, z, x, y, extension
        raise AssertionError("mosaic tiles are not part of this fixture")

    async def thumbnail(self, source: TiffSource, *, edge: int) -> TilerImage:
        del source
        small = self.image.copy()
        small.thumbnail((edge, edge), Image.Resampling.LANCZOS)
        body = _png(small)
        self.thumbnails.append((edge, body))
        return TilerImage(body, "image/png")

    async def read_window(
        self, source: TiffSource, *, col: int, row: int, width: int, height: int
    ) -> TilerWindow:
        del source
        if self.corrupt_body is not None:
            self.windows.append((col, row, width, height, self.corrupt_body))
            return TilerWindow(
                self.corrupt_body,
                WindowPlacement(
                    col=col,
                    row=row,
                    width=width,
                    height=height,
                    affine=self._affine(col, row),
                    crs=PAGE_CRS,
                ),
            )
        assert width * height <= 1_000_000, (
            f"exceeded tiler window budget: {width}x{height}"
        )
        crop = self.image.crop((col, row, col + width, row + height))
        body = _png(crop)
        self.windows.append((col, row, width, height, body))
        return TilerWindow(
            body,
            WindowPlacement(
                col=col,
                row=row,
                width=width,
                height=height,
                affine=self._affine(col, row),
                crs=PAGE_CRS,
            ),
        )

    async def close(self) -> None:
        self.closed = True


class Storage:
    def __init__(self) -> None:
        self.load_calls = 0

    async def load(self, bucket: str, path: str) -> BytesIO:
        del bucket, path
        self.load_calls += 1
        return BytesIO(b"")


class Harness:
    def __init__(
        self,
        *,
        uow: InMemoryUnitOfWork,
        tiler: CanvasTiler,
        images: ArtifactImageService,
        thumbnails: ArtifactThumbnailService,
        views: ArtifactSourceViewService,
        tiff: ArtifactObject,
        virtual: ArtifactObject,
        storage: Storage,
    ) -> None:
        self.uow = uow
        self.tiler = tiler
        self.images = images
        self.thumbnails = thumbnails
        self.views = views
        self.tiff = tiff
        self.virtual = virtual
        self.storage = storage


async def _make(
    image: Image.Image,
    steps: list[RasterTransformStep],
    *,
    max_level: int,
    transforms: Mapping[tuple[str, int], RasterTransform[Any]] | None = None,
) -> Harness:
    tiff = ArtifactObject(
        workspace_id=WS,
        artifact_type="file.tiff",
        schema_version=1,
        content_type="image/tiff",
        bucket="bucket",
        object_key="workspace/scan.tif",
        sha256=TIFF_SHA,
        byte_size=2048,
    )
    virtual_model = VirtualRaster(
        source=Ref[TiffFile](
            artifact_id=tiff.id,
            artifact_type="file.tiff",
            schema_version=1,
            content_hash=TIFF_SHA,
        ),
        steps=steps,
    )
    virtual = ArtifactObject(
        workspace_id=WS,
        artifact_type="image.virtual_raster",
        schema_version=1,
        content_type="application/json",
        inline_payload=cast(JsonObject, virtual_model.model_dump(mode="json")),
    )
    uow = InMemoryUnitOfWork()
    async with uow:
        await uow.artifacts.add(tiff)
        await uow.artifacts.add(virtual)
        await uow.commit()
    tiler = CanvasTiler(image, max_level=max_level)
    images = ArtifactImageService(
        uow,
        _tiler_config(),
        cast(TilerPort, tiler),
        raster_transforms=(
            dict(transforms) if transforms is not None else IMAGE_TRANSFORMS_BY_KEY
        ),
    )
    storage = Storage()
    thumbnails = ArtifactThumbnailService(uow, cast(FileStoragePort, storage), images)
    views = ArtifactSourceViewService(uow, cast(FileStoragePort, storage), images)
    return Harness(
        uow=uow,
        tiler=tiler,
        images=images,
        thumbnails=thumbnails,
        views=views,
        tiff=tiff,
        virtual=virtual,
        storage=storage,
    )


async def test_info_uses_the_derived_digest_and_honors_if_none_match() -> None:
    harness = await _make(
        Image.new("RGB", (64, 48), (20, 140, 200)), [_grayscale()], max_level=0
    )
    raw = await harness.images.info(WS, harness.tiff.id, page=0, if_none_match=None)
    derived = await harness.images.info(
        WS, harness.virtual.id, page=0, if_none_match=None
    )
    assert ImageInfoResponse.model_validate_json(derived.body).width == 64
    assert derived.etag != raw.etag
    assert (
        derived_raster_digest(TIFF_SHA, [_grayscale()], IMAGE_TRANSFORMS_BY_KEY)
        != TIFF_SHA
    )

    cached = await harness.images.info(
        WS, harness.virtual.id, page=0, if_none_match=derived.etag
    )
    assert cached.not_modified is True
    assert cached.body == b""
    assert cached.etag == derived.etag


async def test_tiles_match_a_full_frame_normalize_across_the_seam() -> None:
    sheet = _sheet()
    steps = [_normalize(35)]
    harness = await _make(sheet, steps, max_level=1)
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
    stitched.paste(_open(left.body).convert("RGB"), (0, 0))
    stitched.paste(_open(right.body).convert("RGB"), (256, 0))
    full = _open(
        apply_raster_steps(
            _png(sheet),
            steps,
            IMAGE_TRANSFORMS_BY_KEY,
            width=512,
            height=512,
            scale=1.0,
        )
    ).crop((0, 0, 512, 256))
    diff, where = _max_channel_diff(stitched, full)
    assert diff <= 2, f"tile seam differs by {diff} at {where}"


async def test_transparent_tiles_keep_their_alpha() -> None:
    blank = Image.new("RGBA", (32, 24), (255, 0, 0, 0))
    harness = await _make(blank, [_normalize(25)], max_level=0)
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
    direct = _png(blank)
    assert untouched.body == direct
    assert _is_fully_transparent(untouched.body)
    assert _open(untouched.body).getpixel((0, 0)) != (255, 255, 255, 255)

    mixed = Image.new("RGBA", (32, 16), (0, 0, 255, 255))
    for y in range(16):
        for x in range(16):
            mixed.putpixel((x, y), (255, 0, 0, 0))
    mixed_harness = await _make(mixed, [_grayscale()], max_level=0)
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
    output = _open(rendered.body)
    assert _alphas(output) == _alphas(mixed)
    assert _rgb(output, 24, 8)[0] == _rgb(output, 24, 8)[1] == _rgb(output, 24, 8)[2]
    assert _rgb(output, 24, 8) != (0, 0, 255)


async def test_thumbnail_uses_the_derived_etag() -> None:
    image = Image.new("RGB", (180, 90), (200, 10, 10))
    harness = await _make(image, [_grayscale()], max_level=0)
    raw = await harness.images.thumbnail(
        WS, harness.tiff.id, edge=64, page=0, if_none_match=None
    )
    derived = await harness.images.thumbnail(
        WS, harness.virtual.id, edge=64, page=0, if_none_match=None
    )
    assert derived.etag != raw.etag
    thumb = _open(derived.body)
    assert (
        _rgb(thumb, thumb.width // 2, thumb.height // 2)[0]
        == _rgb(thumb, thumb.width // 2, thumb.height // 2)[1]
    )
    cached = await harness.images.thumbnail(
        WS, harness.virtual.id, edge=64, page=0, if_none_match=derived.etag
    )
    assert cached.not_modified is True
    assert cached.etag == derived.etag


async def test_read_window_crops_the_padded_transform_and_shifts_the_affine() -> None:
    image = Image.new("RGB", (200, 120))
    pixels: list[tuple[int, int, int]] = [
        (40 + x, 80 + y // 2, 30) for y in range(120) for x in range(200)
    ]
    image.putdata(pixels)  # pyright: ignore[reportUnknownMemberType]
    steps = [_normalize(25)]
    harness = await _make(image, steps, max_level=0)
    window = await harness.images.read_window(
        _access(), harness.virtual.id, col=40, row=10, width=30, height=20, page=0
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
    opened = _open(window.body)
    assert opened.size == (30, 20)

    pad_left, pad_top = 25, 10
    pad_right, pad_bottom = 25, 25
    read_w = 30 + pad_left + pad_right
    read_h = 20 + pad_top + pad_bottom
    padded = image.crop(
        (40 - pad_left, 10 - pad_top, 40 - pad_left + read_w, 10 - pad_top + read_h)
    )
    expected = _open(
        apply_raster_steps(
            _png(padded),
            steps,
            IMAGE_TRANSFORMS_BY_KEY,
            width=read_w,
            height=read_h,
            scale=1.0,
        )
    ).crop((pad_left, pad_top, pad_left + 30, pad_top + 20))
    diff, where = _max_channel_diff(opened.convert("RGB"), expected.convert("RGB"))
    assert diff == 0, where
    assert harness.tiler.windows[-1][:4] == (
        40 - pad_left,
        10 - pad_top,
        read_w,
        read_h,
    )


async def test_open_run_tiff_page_exposes_the_root_and_derived_digest() -> None:
    image = Image.new("RGB", (48, 36), (10, 180, 30))
    steps = [_grayscale()]
    harness = await _make(image, steps, max_level=0)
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
    harness = await _make(blank, [_normalize(25)], max_level=0)
    page = await harness.images.open_run_tiff_page(WS, harness.virtual.id, page=0)
    body = await page.read(col=0, row=0, width=32, height=32)
    assert body == _png(blank)
    assert _is_fully_transparent(body)

    mixed = Image.new("RGBA", (40, 20), (0, 0, 255, 255))
    for y in range(20):
        for x in range(20):
            mixed.putpixel((x, y), (255, 0, 0, 0))
    mixed_harness = await _make(mixed, [_grayscale()], max_level=0)
    mixed_page = await mixed_harness.images.open_run_tiff_page(
        WS, mixed_harness.virtual.id, page=0
    )
    assert mixed_page.read_thumbnail is not None
    thumb = await mixed_page.read_thumbnail(edge=64)
    assert thumb == mixed_harness.tiler.thumbnails[-1][1]
    opened = _open(thumb)
    assert "A" in opened.getbands()
    corner = opened.getpixel((opened.width - 1, opened.height // 2))
    assert isinstance(corner, tuple)
    assert int(corner[2]) > 200
    assert int(corner[3]) == 255


async def test_resolution_errors_keep_their_statuses() -> None:
    image = Image.new("RGB", (16, 16), (1, 2, 3))
    harness = await _make(image, [_grayscale()], max_level=0)

    missing = UUID(int=99)
    with pytest.raises(ImageProxyError) as missing_info:
        await harness.images.info(WS, missing, page=0, if_none_match=None)
    assert missing_info.value.status == 404
    with pytest.raises(UserFacingNodeError, match="Artifact not found"):
        await harness.images.open_run_tiff_page(WS, missing, page=0)

    no_payload = ArtifactObject(
        workspace_id=WS,
        artifact_type="image.virtual_raster",
        schema_version=1,
        content_type="application/json",
        inline_payload=None,
    )
    missing_root = ArtifactObject(
        workspace_id=WS,
        artifact_type="image.virtual_raster",
        schema_version=1,
        content_type="application/json",
        inline_payload=cast(
            JsonObject,
            VirtualRaster(
                source=Ref[TiffFile](
                    artifact_id=UUID(int=77),
                    artifact_type="file.tiff",
                    schema_version=1,
                ),
                steps=[],
            ).model_dump(mode="json"),
        ),
    )
    png = ArtifactObject(
        workspace_id=WS,
        artifact_type="file.image",
        schema_version=1,
        content_type="image/png",
        bucket="bucket",
        object_key="workspace/scan.png",
        sha256="b" * 64,
        byte_size=10,
    )
    not_tiff = ArtifactObject(
        workspace_id=WS,
        artifact_type="image.virtual_raster",
        schema_version=1,
        content_type="application/json",
        inline_payload=cast(
            JsonObject,
            VirtualRaster(
                source=Ref[TiffFile](
                    artifact_id=png.id,
                    artifact_type="file.tiff",
                    schema_version=1,
                ),
                steps=[],
            ).model_dump(mode="json"),
        ),
    )
    unknown = ArtifactObject(
        workspace_id=WS,
        artifact_type="image.virtual_raster",
        schema_version=1,
        content_type="application/json",
        inline_payload=cast(
            JsonObject,
            VirtualRaster(
                source=Ref[TiffFile](
                    artifact_id=harness.tiff.id,
                    artifact_type="file.tiff",
                    schema_version=1,
                ),
                steps=[
                    RasterTransformStep(
                        transform_id="image.missing", version=1, config={}
                    )
                ],
            ).model_dump(mode="json"),
        ),
    )
    async with harness.uow:
        await harness.uow.artifacts.add(no_payload)
        await harness.uow.artifacts.add(missing_root)
        await harness.uow.artifacts.add(png)
        await harness.uow.artifacts.add(not_tiff)
        await harness.uow.artifacts.add(unknown)
        await harness.uow.commit()

    expected = (
        (no_payload.id, 422),
        (missing_root.id, 404),
        (not_tiff.id, 415),
        (unknown.id, 422),
    )
    for artifact_id, status in expected:
        with pytest.raises(ImageProxyError) as exc_info:
            await harness.images.info(WS, artifact_id, page=0, if_none_match=None)
        assert exc_info.value.status == status


async def test_thumbnail_service_routes_a_virtual_raster_to_the_image_service() -> None:
    harness = await _make(
        Image.new("RGB", (80, 40), (220, 30, 30)), [_grayscale()], max_level=0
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


async def test_source_views_describe_overview_and_region() -> None:
    image = Image.new("RGB", (80, 40), (200, 20, 20))
    harness = await _make(image, [_grayscale()], max_level=0)
    described = await harness.views.info(_access(), harness.virtual.id, page=0)
    assert described.source_kind == "tiff"
    assert described.width == 80
    assert described.height == 40
    assert described.media_type == "image/tiff"

    overview = await harness.views.overview(
        _access(), harness.virtual.id, page=0, max_edge=128
    )
    assert overview.meta.source_kind == "tiff"
    assert overview.meta.source_width == 80
    picture = _open(overview.png)
    assert _rgb(picture, 1, 1)[0] == _rgb(picture, 1, 1)[1] == _rgb(picture, 1, 1)[2]

    region = await harness.views.region(
        _access(),
        harness.virtual.id,
        page=0,
        region=SourceRegionResponse(x=10, y=4, width=20, height=12),
        max_edge=1024,
    )
    assert region.meta.region.width == 20
    assert region.meta.region.height == 12
    assert region.meta.output_width == 20
    assert region.meta.output_height == 12
    assert region.meta.placement is not None
    assert region.meta.placement.crs == PAGE_CRS
    assert region.meta.placement.affine[2] == 2.0 * 10 + 1000.0
    crop = _open(region.png)
    assert crop.size == (20, 12)
    assert _rgb(crop, 1, 1)[0] == _rgb(crop, 1, 1)[1]


def test_content_kind_of_a_virtual_raster_is_tiff() -> None:
    artifact = ArtifactObject(
        workspace_id=WS,
        artifact_type="image.virtual_raster",
        schema_version=1,
        content_type="application/json",
    )
    assert content_kind_of(artifact) == "tiff"
    assert content_kind_of(None) == "missing"


async def test_large_window_splits_padded_read_and_keeps_full_halo() -> None:
    # A standard 1000x1000 detection window with halo=25 requires a 1050x1050
    # padded read (1,102,500 px > tiler's 1,000,000 px cap). The API must split
    # the padded read into <=1M sub-windows instead of dropping the halo.
    side = 1080
    grad_x = Image.linear_gradient("L").resize((side, side), Image.Resampling.BILINEAR)
    grad_y = grad_x.transpose(Image.Transpose.ROTATE_90)
    image = Image.merge("RGB", (grad_x, grad_y, Image.new("L", (side, side), 90)))
    steps = [_normalize(25)]
    harness = await _make(image, steps, max_level=2)

    window = await harness.images.read_window(
        _access(), harness.virtual.id, col=40, row=40, width=1000, height=1000, page=0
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
    expected = _open(
        apply_raster_steps(
            _png(padded),
            steps,
            IMAGE_TRANSFORMS_BY_KEY,
            width=1050,
            height=1050,
            scale=1.0,
        )
    ).crop((25, 25, 1025, 1025))
    actual = _open(window.body).convert("RGB")
    assert actual.size == (1000, 1000)
    diff_extrema = ImageChops.difference(actual, expected.convert("RGB")).getextrema()
    max_diff = max(
        high
        for pair in cast(tuple[tuple[int, int], ...], diff_extrema)
        for _, high in (pair,)
    )
    assert max_diff == 0, f"split padded window differed by {max_diff}"


async def test_transparent_tile_skips_neighbor_fetches() -> None:
    blank = Image.new("RGBA", (512, 512), (0, 0, 0, 0))
    harness = await _make(blank, [_normalize(25)], max_level=1)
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
    assert _is_fully_transparent(rendered.body)
    assert harness.tiler.tiles == [(1, 0, 0)]


async def test_cross_workspace_root_tiff_returns_404() -> None:
    other_ws = UUID("00000000-0000-0000-0000-000000000999")
    harness = await _make(
        Image.new("RGB", (32, 32), (20, 40, 60)), [_grayscale()], max_level=0
    )
    foreign_tiff = ArtifactObject(
        workspace_id=other_ws,
        artifact_type="file.tiff",
        schema_version=1,
        content_type="image/tiff",
        bucket="bucket",
        object_key="foreign/scan.tif",
        sha256="c" * 64,
        byte_size=1024,
    )
    crafted_virtual = ArtifactObject(
        workspace_id=WS,
        artifact_type="image.virtual_raster",
        schema_version=1,
        content_type="application/json",
        inline_payload=cast(
            JsonObject,
            VirtualRaster(
                source=Ref[TiffFile](
                    artifact_id=foreign_tiff.id,
                    artifact_type="file.tiff",
                    schema_version=1,
                ),
                steps=[_grayscale()],
            ).model_dump(mode="json"),
        ),
    )
    async with harness.uow as uow:
        await uow.artifacts.add(foreign_tiff)
        await uow.artifacts.add(crafted_virtual)
        await uow.commit()

    with pytest.raises(ImageProxyError) as exc_info:
        await harness.images.info(WS, crafted_virtual.id, page=0, if_none_match=None)
    assert exc_info.value.status == 404


async def test_rotated_affine_shifts_cross_terms_accurately() -> None:
    rotated = (2.0, 0.5, 1000.0, -0.3, -2.0, 5000.0)
    image = Image.new("RGB", (160, 120), (140, 140, 140))
    harness = await _make(image, [_normalize(25)], max_level=0)
    harness.tiler.page_affine = rotated
    window = await harness.images.read_window(
        _access(), harness.virtual.id, col=40, row=30, width=30, height=20, page=0
    )
    a, b, c, d, e, f = rotated
    expected_affine = (a, b, a * 40 + b * 30 + c, d, e, d * 40 + e * 30 + f)
    assert window.placement.affine is not None
    assert all(
        isclose(got, want, abs_tol=1e-9)
        for got, want in zip(window.placement.affine, expected_affine, strict=True)
    )


async def test_sub_halo_edge_tile_and_missing_neighbor_404_clamp_cleanly() -> None:
    # 270x270 sheet with tile_size=256: right/bottom tiles are only 14 px wide (< halo=35).
    narrow = Image.new("RGB", (270, 270))
    pixels: list[tuple[int, int, int]] = [
        (80 + (x * 140) // 270, 100 + (y * 100) // 270, 120)
        for y in range(270)
        for x in range(270)
    ]
    narrow.putdata(pixels)  # pyright: ignore[reportUnknownMemberType]
    steps = [_normalize(35)]
    harness = await _make(narrow, steps, max_level=1)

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
    stitched.paste(_open(left.body).convert("RGB"), (0, 0))
    stitched.paste(_open(right.body).convert("RGB"), (256, 0))
    full = _open(
        apply_raster_steps(
            _png(narrow),
            steps,
            IMAGE_TRANSFORMS_BY_KEY,
            width=270,
            height=270,
            scale=1.0,
        )
    ).crop((0, 0, 270, 256))
    diff, where = _max_channel_diff(stitched, full)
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
    assert _open(degraded.body).size == (256, 256)


async def test_corrupt_tiler_bytes_map_to_422_not_500() -> None:
    harness = await _make(
        Image.new("RGB", (32, 32), (10, 20, 30)), [_grayscale()], max_level=0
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
            _access(), harness.virtual.id, col=0, row=0, width=16, height=16, page=0
        )
    assert win_err.value.status == 422


def _polygon_mask_step(
    left: float, top: float, right: float, bottom: float
) -> RasterTransformStep:
    ring = [
        [left, top],
        [right, top],
        [right, bottom],
        [left, bottom],
        [left, top],
    ]
    config = PolygonMaskConfig(polygons=[[ring]], fill=(255, 255, 255))
    dumped = config.model_dump(mode="json")
    assert isinstance(dumped, dict)
    return RasterTransformStep(
        transform_id="gis.polygon_mask",
        version=1,
        config=cast(JsonObject, dumped),
    )


def _mask_transforms() -> Mapping[tuple[str, int], RasterTransform[Any]]:
    transform = PolygonMaskTransform()
    return {**IMAGE_TRANSFORMS_BY_KEY, transform.key: transform}


async def test_polygon_mask_native_window_uses_the_window_origin() -> None:
    image = Image.new("RGB", (200, 120), (10, 200, 30))
    # Mask square over source pixel corners (50, 30)-(100, 80).
    harness = await _make(
        image,
        [_polygon_mask_step(50.0, 30.0, 100.0, 80.0)],
        max_level=0,
        transforms=_mask_transforms(),
    )
    window = await harness.images.read_window(
        _access(), harness.virtual.id, col=40, row=20, width=30, height=20, page=0
    )
    opened = _open(window.body)
    assert opened.size == (30, 20)
    # Buffer pixel (5, 5) is source pixel (45, 25): outside the square.
    assert _rgb(opened, 5, 5) == (255, 255, 255)
    # Buffer pixel (15, 15) is source pixel (55, 35): inside the square.
    assert _rgb(opened, 15, 15) == (10, 200, 30)


async def test_polygon_mask_tiles_use_the_tile_grid_origin() -> None:
    image = Image.new("RGB", (512, 512), (10, 200, 30))
    harness = await _make(
        image,
        [_polygon_mask_step(100.0, 100.0, 200.0, 200.0)],
        max_level=0,
        transforms=_mask_transforms(),
    )
    first = await harness.images.tile(
        WS,
        harness.virtual.id,
        z=0,
        x=0,
        y=0,
        extension="png",
        page=0,
        if_none_match=None,
    )
    opened = _open(first.body)
    assert _rgb(opened, 50, 50) == (255, 255, 255)
    assert _rgb(opened, 150, 150) == (10, 200, 30)

    # The next tile column starts at source pixel 256, past the square, so the
    # whole tile is masked out.
    second = await harness.images.tile(
        WS,
        harness.virtual.id,
        z=0,
        x=1,
        y=0,
        extension="png",
        page=0,
        if_none_match=None,
    )
    opened_second = _open(second.body)
    assert _rgb(opened_second, 10, 10) == (255, 255, 255)
    assert _rgb(opened_second, 200, 200) == (255, 255, 255)


async def test_polygon_mask_thumbnail_uses_the_page_origin_and_scale() -> None:
    image = Image.new("RGB", (512, 512), (10, 200, 30))
    harness = await _make(
        image,
        [_polygon_mask_step(100.0, 100.0, 200.0, 200.0)],
        max_level=0,
        transforms=_mask_transforms(),
    )
    read = await harness.images.thumbnail(
        WS, harness.virtual.id, edge=256, page=0, if_none_match=None
    )
    opened = _open(read.body)
    assert opened.size == (256, 256)
    # scale is 0.5, so the square covers thumbnail pixels (50, 50)-(100, 100).
    assert _rgb(opened, 25, 25) == (255, 255, 255)
    assert _rgb(opened, 75, 75) == (10, 200, 30)
