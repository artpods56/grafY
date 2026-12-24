"""In-memory services, transforms, and pixel checks for virtual raster tests."""

from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from hashlib import sha256
from io import BytesIO
from math import isclose
from typing import Any, cast
from uuid import UUID

from grafy_api.adapters.wms import WmsTileClient
from grafy_api.features.artifacts.availability import ArtifactAvailability
from grafy_api.features.artifacts.geo.raster_masks import (
    RasterMaskCache,
)
from grafy_api.features.artifacts.geo.service import ArtifactGeoService
from grafy_api.features.artifacts.geo.tiles import ArtifactGeoTileService
from grafy_api.features.artifacts.images.service import ArtifactImageService
from grafy_api.features.artifacts.source.service import ArtifactSourceViewService
from grafy_api.features.artifacts.thumbnails.service import ArtifactThumbnailService
from grafy_api.ports.tiler import (
    ImageInfoResponse,
    ImageProxyError,
    TiffSource,
    TileExtension,
    TilerImage,
    TilerPort,
    TilerWindow,
    WindowPlacement,
)
from grafy_core.artifacts import ArtifactObject, JsonObject
from grafy_core.artifacts.documents import TiffFile
from grafy_core.nodes.context import NodeExecutionContext
from grafy_core.artifacts.declared_values import note_declaration
from grafy_core.nodes.ports import Ref
from grafy_core.ports.storage import (
    FileStoragePort,
    SaveFileCommand,
    StoredFile,
    StoredObjectInfo,
)
from grafy_core.raster.transforms import (
    VIRTUAL_RASTER,
    RasterMask,
    RasterTransform,
    RasterTransformStep,
    VirtualRaster,
)
from grafy_core.raster.windows import TiffPixelWindow
from grafy_core.runtime.artifact_values import ArtifactValues
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_core.runtime.materialization import MaterializationProvenance
from grafy_core.runtime.persistence import ArtifactWriteContext
from grafy_core.spatial.artifacts import GEO_FEATURE_COLLECTION
from grafy_core.spatial.contracts import (
    GeoFeatureCollection,
    GeoMapLayer,
    GeoRasterArtifactSource,
    GeoRasterStyle,
)
from grafy_plugin_gis.persistence import feature_collection_artifact
from grafy_plugin_map_toponyms.tiff_scan import (
    _is_fully_transparent,  # pyright: ignore[reportPrivateUsage]
)
from grafy_shared.config.tiler import TilerConfig
from PIL import Image, ImageDraw
from pydantic import BaseModel, HttpUrl, SecretStr

# See plugins/image/tests/test_preprocess.py: the image plugin's node body
# needs VirtualRaster noted before import.
note_declaration(VirtualRaster, VIRTUAL_RASTER.key)

from grafy_plugin_gis.mask import SHAPELY_RASTER_MASK_COMPILER  # noqa: E402
from grafy_plugin_image.transforms import (  # noqa: E402
    IMAGE_TRANSFORMS_BY_KEY,
    GrayscaleConfig,
    NormalizeBackgroundConfig,
)

is_fully_transparent = _is_fully_transparent

WS = UUID(int=1)
USER = UUID(int=9)
PAGE_AFFINE = (2.0, 0.0, 1000.0, 0.0, -2.0, 5000.0)
PAGE_CRS = "EPSG:2180"
TIFF_SHA = "a" * 64


def encode_png(image: Image.Image) -> bytes:
    buffer = BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def open_image(data: bytes) -> Image.Image:
    image = Image.open(BytesIO(data))
    image.load()  # pyright: ignore[reportUnknownMemberType]
    return image


def rgb(image: Image.Image, x: int, y: int) -> tuple[int, int, int]:
    pixel = image.convert("RGB").getpixel((x, y))
    assert isinstance(pixel, tuple)
    return int(pixel[0]), int(pixel[1]), int(pixel[2])


def rgba(image: Image.Image, x: int, y: int) -> tuple[int, int, int, int]:
    pixel = image.convert("RGBA").getpixel((x, y))
    assert isinstance(pixel, tuple)
    return int(pixel[0]), int(pixel[1]), int(pixel[2]), int(pixel[3])


def assert_close_sequence(
    actual: Sequence[float] | None, expected: Sequence[float]
) -> None:
    assert actual is not None
    assert len(actual) == len(expected)
    assert all(
        isclose(got, want, abs_tol=1e-9)
        for got, want in zip(actual, expected, strict=True)
    )


def max_channel_diff(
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
                    rgb(left_rgb, x, y), rgb(right_rgb, x, y), strict=True
                )
            )
            if delta > worst:
                worst = delta
                where = (x, y)
    return worst, where


def alphas(image: Image.Image) -> list[int]:
    band = image.getchannel("A")
    values: list[int] = []
    for y in range(band.height):
        for x in range(band.width):
            pixel = band.getpixel((x, y))
            assert isinstance(pixel, int)
            values.append(pixel)
    return values


def step(transform_id: str, config: BaseModel) -> RasterTransformStep:
    dumped = config.model_dump(mode="json")
    assert isinstance(dumped, dict)
    return RasterTransformStep(
        transform_id=transform_id,
        version=1,
        config=cast(JsonObject, dumped),
    )


def normalize(radius: int = 35) -> RasterTransformStep:
    return step(
        "image.normalize_background",
        NormalizeBackgroundConfig(radius_px=radius, target_background=235),
    )


def grayscale() -> RasterTransformStep:
    return step("image.grayscale", GrayscaleConfig())


def tiler_config() -> TilerConfig:
    return TilerConfig(
        _env_file=None,  # pyright: ignore[reportCallIssue]
        tiler_url=HttpUrl("http://tiler:8100"),
        tiler_shared_key=SecretStr("test-key-" * 8),
    )


def sheet() -> Image.Image:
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
        page_count: int = 1,
        page_affine: tuple[float, float, float, float, float, float] = PAGE_AFFINE,
        page_crs: str = PAGE_CRS,
        tile_format: TileExtension = "png",
    ) -> None:
        self.image = image
        self.max_level = max_level
        self.tile_size = 256
        self.page_count = page_count
        self.page_affine = page_affine
        self.page_crs = page_crs
        self.tile_format: TileExtension = tile_format
        self.tiles: list[tuple[int, int, int]] = []
        self.info_pages: list[int] = []
        self.geo_tile_pages: list[int] = []
        self.geo_tiles: list[tuple[int, int, int]] = []
        self.missing_tiles: set[tuple[int, int, int]] = set()
        self.corrupt_body: bytes | None = None
        self.windows: list[tuple[int, int, int, int, bytes]] = []
        self.thumbnails: list[tuple[int, bytes]] = []
        self.closed = False

    def _affine(
        self, col: int, row: int
    ) -> tuple[float, float, float, float, float, float]:
        a, b, c, d, e, f = self.page_affine
        return (a, b, a * col + b * row + c, d, e, d * col + e * row + f)

    async def info(self, source: TiffSource) -> ImageInfoResponse:
        self.info_pages.append(source.page)
        return ImageInfoResponse(
            width=self.image.width,
            height=self.image.height,
            page_count=self.page_count,
            has_alpha="A" in self.image.getbands(),
            tile_size=256,
            min_level=0,
            max_level=self.max_level,
            tile_format=self.tile_format,
            georeferenced=True,
            bounds_wgs84=(10.0, 40.0, 11.0, 41.0),
        )

    async def tile(
        self,
        source: TiffSource,
        *,
        z: int,
        x: int,
        y: int,
        extension: TileExtension,
    ) -> TilerImage:
        del source
        if extension != self.tile_format:
            raise ImageProxyError(404, "Tile format not found")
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
        if extension == "jpg":
            buffer = BytesIO()
            crop.save(buffer, format="JPEG")
            return TilerImage(buffer.getvalue(), "image/jpeg")
        return TilerImage(encode_png(crop), "image/png")

    async def geo_tile(
        self,
        source: TiffSource,
        *,
        z: int,
        x: int,
        y: int,
        extension: TileExtension,
    ) -> TilerImage:
        del extension
        self.geo_tile_pages.append(source.page)
        self.geo_tiles.append((z, x, y))
        overview = self.image.resize((256, 256), Image.Resampling.NEAREST)
        return TilerImage(encode_png(overview), "image/png")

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
        body = encode_png(small)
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
                    crs=self.page_crs,
                ),
            )
        assert width * height <= 1_000_000, (
            f"exceeded tiler window budget: {width}x{height}"
        )
        crop = self.image.crop((col, row, col + width, row + height))
        body = encode_png(crop)
        self.windows.append((col, row, width, height, body))
        return TilerWindow(
            body,
            WindowPlacement(
                col=col,
                row=row,
                width=width,
                height=height,
                affine=self._affine(col, row),
                crs=self.page_crs,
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


class InMemoryObjectStore:
    """Small storage stub with real object identities for artifact persistence."""

    def __init__(self) -> None:
        self.objects: dict[tuple[str, str], bytes] = {}
        self.load_calls = 0

    async def save(self, command: SaveFileCommand) -> StoredFile:
        content = command.stream.read()
        self.objects[(command.bucket, command.path)] = content
        return StoredFile(
            bucket=command.bucket,
            path=command.path,
            etag=None,
            version_id=None,
            byte_size=len(content),
            sha256=sha256(content).hexdigest(),
        )

    async def move(self, bucket: str, source_path: str, destination_path: str) -> None:
        self.objects[(bucket, destination_path)] = self.objects.pop(
            (bucket, source_path)
        )

    async def load(self, bucket: str, path: str) -> BytesIO:
        self.load_calls += 1
        return BytesIO(self.objects[(bucket, path)])

    async def open_chunks(self, bucket: str, path: str) -> BytesIO:
        return BytesIO(self.objects[(bucket, path)])

    async def stat(self, bucket: str, path: str) -> StoredObjectInfo | None:
        content = self.objects.get((bucket, path))
        if content is None:
            return None
        return StoredObjectInfo(
            bucket=bucket,
            path=path,
            byte_size=len(content),
            etag=None,
            version_id=None,
        )

    async def load_range(
        self, bucket: str, path: str, start: int, end_exclusive: int
    ) -> bytes:
        return self.objects[(bucket, path)][start:end_exclusive]

    async def delete(self, bucket: str, path: str) -> None:
        self.objects.pop((bucket, path), None)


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
        storage: Any,
        geo: ArtifactGeoService | None = None,
        tiles: ArtifactGeoTileService | None = None,
        features: ArtifactObject | None = None,
    ) -> None:
        self.uow = uow
        self.tiler = tiler
        self.images = images
        self.thumbnails = thumbnails
        self.views = views
        self.tiff = tiff
        self.virtual = virtual
        self.storage = storage
        self.geo = geo
        self.tiles = tiles
        self.features = features


async def make(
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
        tiler_config(),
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


MASK_FILL = (12, 34, 56)
MASK_CRS = "EPSG:4326"
MASK_SOURCE_BOUNDS = (10.0, 40.0, 11.0, 41.0)


def mask_collection(
    image: Image.Image,
    pixel_bounds: tuple[float, float, float, float],
) -> GeoFeatureCollection:
    left, top, right, bottom = pixel_bounds
    west = MASK_SOURCE_BOUNDS[0] + left / image.width
    east = MASK_SOURCE_BOUNDS[0] + right / image.width
    north = MASK_SOURCE_BOUNDS[3] - top / image.height
    south = MASK_SOURCE_BOUNDS[3] - bottom / image.height
    ring = [
        [west, south],
        [east, south],
        [east, north],
        [west, north],
        [west, south],
    ]
    features = cast(
        list[JsonObject],
        [
            {
                "type": "Feature",
                "properties": {"kind": "mask"},
                "geometry": {"type": "Polygon", "coordinates": [ring]},
            }
        ],
    )
    return GeoFeatureCollection.from_features(features, "mask.geojson")


async def store_feature_collection(
    uow: InMemoryUnitOfWork,
    storage: InMemoryObjectStore,
    collection: GeoFeatureCollection,
) -> ArtifactObject:
    values = ArtifactValues(
        (feature_collection_artifact(),),
        uow=uow,
        storage=cast(FileStoragePort, storage),
        bucket="bucket",
        storage_backend="memory",
    )
    ref = await values.write(
        GEO_FEATURE_COLLECTION.key,
        collection,
        ArtifactWriteContext(
            node_context=NodeExecutionContext(workspace_id=WS, node_id="mask-test"),
            provenance=MaterializationProvenance(refs_by_input={}),
        ),
    )
    async with uow as transaction:
        artifact = await transaction.artifacts.get(WS, ref.artifact_id)
    assert artifact is not None
    return artifact


async def make_masked(
    image: Image.Image,
    *,
    steps: list[RasterTransformStep] | None = None,
    window: TiffPixelWindow | None = None,
    pixel_bounds: tuple[float, float, float, float] = (100.0, 100.0, 200.0, 200.0),
    max_level: int = 0,
    tile_format: TileExtension = "png",
) -> Harness:
    collection = mask_collection(image, pixel_bounds)
    uow = InMemoryUnitOfWork()
    storage = InMemoryObjectStore()
    features = await store_feature_collection(uow, storage, collection)
    tiff = ArtifactObject(
        workspace_id=WS,
        artifact_type="file.tiff",
        schema_version=1,
        content_type="image/tiff",
        bucket="bucket",
        object_key="workspace/masked-scan.tif",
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
        steps=steps or [],
        window=window,
        masks=[
            RasterMask(
                features=features.ref(),
                fill=MASK_FILL,
                page=window.page if window else 0,
            )
        ],
    )
    virtual = ArtifactObject(
        workspace_id=WS,
        artifact_type="image.virtual_raster",
        schema_version=1,
        content_type="application/json",
        inline_payload=cast(JsonObject, virtual_model.model_dump(mode="json")),
    )
    async with uow:
        await uow.artifacts.add(tiff)
        await uow.artifacts.add(virtual)
        await uow.commit()

    page_affine = (
        1.0 / image.width,
        0.0,
        MASK_SOURCE_BOUNDS[0],
        0.0,
        -1.0 / image.height,
        MASK_SOURCE_BOUNDS[3],
    )
    tiler = CanvasTiler(
        image,
        max_level=max_level,
        page_count=window.page + 1 if window else 1,
        page_affine=page_affine,
        page_crs=MASK_CRS,
        tile_format=tile_format,
    )
    config = tiler_config()
    cache = RasterMaskCache(
        uow,
        cast(FileStoragePort, storage),
        SHAPELY_RASTER_MASK_COMPILER,
    )
    images = ArtifactImageService(
        uow,
        config,
        cast(TilerPort, tiler),
        raster_transforms=IMAGE_TRANSFORMS_BY_KEY,
        storage=cast(FileStoragePort, storage),
        raster_mask_compiler=SHAPELY_RASTER_MASK_COMPILER,
        mask_cache=cache,
    )
    thumbnails = ArtifactThumbnailService(uow, cast(FileStoragePort, storage), images)
    views = ArtifactSourceViewService(uow, cast(FileStoragePort, storage), images)
    availability = ArtifactAvailability(uow)
    geo = ArtifactGeoService(
        uow,
        cast(FileStoragePort, storage),
        availability=availability,
        tiler=cast(TilerPort, tiler),
        tiler_config=config,
        raster_mask_compiler=SHAPELY_RASTER_MASK_COMPILER,
        mask_cache=cache,
    )
    tiles = ArtifactGeoTileService(
        uow,
        cast(FileStoragePort, storage),
        availability=availability,
        wms=WmsTileClient(),
        tiler=cast(TilerPort, tiler),
        tiler_config=config,
        raster_mask_compiler=SHAPELY_RASTER_MASK_COMPILER,
        mask_cache=cache,
    )
    return Harness(
        uow=uow,
        tiler=tiler,
        images=images,
        thumbnails=thumbnails,
        views=views,
        tiff=tiff,
        virtual=virtual,
        storage=storage,
        geo=geo,
        tiles=tiles,
        features=features,
    )


async def add_map_layer(harness: Harness) -> ArtifactObject:
    layer = GeoMapLayer(
        title="Masked raster",
        source=GeoRasterArtifactSource(artifact=harness.virtual.ref()),
        style=GeoRasterStyle(),
    )
    payload = cast(JsonObject, layer.model_dump(mode="json"))
    content = json.dumps(payload, sort_keys=True).encode()
    artifact = ArtifactObject(
        workspace_id=WS,
        artifact_type="geo.map_layer",
        schema_version=1,
        content_type="application/json",
        storage_backend="inline",
        inline_payload=payload,
        byte_size=len(content),
        sha256=sha256(content).hexdigest(),
    )
    async with harness.uow as uow:
        await uow.artifacts.add(artifact)
        await uow.commit()
    return artifact


async def store_window(
    harness: Harness, *, col: int = 256, virtual: bool = True
) -> ArtifactObject:
    artifact = ArtifactObject(
        workspace_id=WS,
        artifact_type="image.virtual_raster",
        schema_version=1,
        content_type="application/json",
        inline_payload={
            "source": harness.tiff.ref().model_dump(mode="json"),
            **((harness.virtual.inline_payload or {}) if virtual else {}),
            "window": {"page": 0, "col": col, "row": 128, "width": 128, "height": 128},
        },
    )
    async with harness.uow as uow:
        await uow.artifacts.add(artifact)
        await uow.commit()
    return artifact
