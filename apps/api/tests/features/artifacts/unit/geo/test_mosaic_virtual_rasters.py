"""Mosaic tiles whose sheets carry deferred steps or spatial masks."""

import asyncio
import json
from collections.abc import Sequence
from hashlib import sha256
from typing import Final, cast

import pytest
from grafy_api.adapters.wms import WmsTileClient
from grafy_api.features.artifacts.availability import ArtifactAvailability
from grafy_api.features.artifacts.geo.raster_masks import RasterMaskCache
from grafy_api.features.artifacts.geo.service import ArtifactGeoService
from grafy_api.features.artifacts.geo.tile_rendering import composite_tiles
from grafy_api.features.artifacts.geo.tiles import ArtifactGeoTileService
from grafy_api.ports.tiler import (
    ImageProxyError,
    TiffSource,
    TileExtension,
    TilerImage,
    TilerPort,
)
from grafy_api.ports.wms import GeoTileRead
from grafy_api.shared.failures import WorkbenchOperationError
from grafy_core.artifacts import ArtifactObject, JsonObject
from grafy_core.artifacts.documents import TiffFile
from grafy_core.nodes import Ref
from grafy_core.ports.storage import FileStoragePort
from grafy_core.raster.transforms import (
    RasterMask,
    RasterTransformStep,
    VirtualRaster,
)
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_core.spatial.contracts import (
    GeoMapLayer,
    GeoRasterMosaicSource,
    GeoRasterStyle,
)
from grafy_plugin_gis.raster.mask import SHAPELY_RASTER_MASK_COMPILER
from grafy_workbench.image.transforms import IMAGE_TRANSFORMS_BY_KEY
from PIL import Image

from apps.api.tests.features.artifacts.raster_support import (
    MASK_FILL,
    WS,
    CanvasTiler,
    InMemoryObjectStore,
    assert_close_sequence,
    encode_png,
    grayscale,
    mask_collection,
    open_image,
    rgba,
    store_feature_collection,
    tiler_config,
)

RED: Final = (200, 20, 10)
GREEN: Final = (10, 200, 30)

# Every sheet covers 10..11 E and 40..41 N. This tile holds that whole square, and
# the masks below keep its western half.
TILE: Final = (8, 135, 96)
KEPT: Final = (74, 114)
MASKED: Final = (165, 114)
WEST_HALF: Final = (0.0, 0.0, 256.0, 512.0)


class SheetTiler(CanvasTiler):
    """Draws each stored TIFF as one flat color over the whole tile."""

    def __init__(self) -> None:
        super().__init__(Image.new("RGB", (512, 512)), max_level=0)
        self.colors: dict[str, tuple[int, ...]] = {}
        self.missing: set[str] = set()
        self.single: list[str] = []
        self.mosaics: list[list[tuple[str, int]]] = []

    async def geo_tile(
        self, source: TiffSource, *, z: int, x: int, y: int, extension: TileExtension
    ) -> TilerImage:
        del z, x, y, extension
        self.single.append(source.key)
        if source.key in self.missing:
            raise ImageProxyError(404, "Tile not found")
        color = self.colors[source.key]
        mode = "RGB" if len(color) == 3 else "RGBA"
        return TilerImage(encode_png(Image.new(mode, (256, 256), color)), "image/png")

    async def geo_mosaic_tile(
        self,
        sources: Sequence[TiffSource],
        *,
        z: int,
        x: int,
        y: int,
        extension: TileExtension,
    ) -> TilerImage:
        del z, x, y, extension
        self.mosaics.append([(source.key, source.page) for source in sources])
        return TilerImage(b"mosaic", "image/png")


class HeldTiler(SheetTiler):
    """Holds every tile until released, and says when four are being drawn."""

    def __init__(self) -> None:
        super().__init__()
        self.active = 0
        self.peak = 0
        self.four_active = asyncio.Event()
        self.release = asyncio.Event()

    async def geo_tile(
        self, source: TiffSource, *, z: int, x: int, y: int, extension: TileExtension
    ) -> TilerImage:
        self.active += 1
        self.peak = max(self.peak, self.active)
        if self.active == 4:
            self.four_active.set()
        await self.release.wait()
        self.active -= 1
        return await super().geo_tile(source, z=z, x=x, y=y, extension=extension)


class Sheets:
    """Stored sheets, their mosaic layers and the services that draw them."""

    def __init__(self, tiler: SheetTiler) -> None:
        self.tiler = tiler
        self.uow = InMemoryUnitOfWork()
        self.objects = InMemoryObjectStore()
        storage = cast(FileStoragePort, self.objects)
        availability = ArtifactAvailability(self.uow)
        cache = RasterMaskCache(self.uow, storage, SHAPELY_RASTER_MASK_COMPILER)
        self.geo = ArtifactGeoService(
            self.uow,
            storage,
            availability=availability,
            tiler=cast(TilerPort, tiler),
            tiler_config=tiler_config(),
            mask_cache=cache,
        )
        self.tiles = ArtifactGeoTileService(
            self.uow,
            storage,
            availability=availability,
            wms=WmsTileClient(),
            tiler=cast(TilerPort, tiler),
            tiler_config=tiler_config(),
            raster_transforms=IMAGE_TRANSFORMS_BY_KEY,
            mask_cache=cache,
        )

    async def add(self, artifact: ArtifactObject) -> ArtifactObject:
        async with self.uow as uow:
            await uow.artifacts.add(artifact)
            await uow.commit()
        return artifact

    async def tiff(self, key: str, color: tuple[int, ...]) -> ArtifactObject:
        self.tiler.colors[key] = color
        return await self.add(
            ArtifactObject(
                workspace_id=WS,
                artifact_type="file.tiff",
                schema_version=1,
                content_type="image/tiff",
                bucket="bucket",
                object_key=key,
                byte_size=4,
                sha256=sha256(key.encode()).hexdigest(),
            )
        )

    async def west_half_mask(self) -> RasterMask:
        features = await store_feature_collection(
            self.uow, self.objects, mask_collection(self.tiler.image, WEST_HALF)
        )
        return RasterMask(features=features.ref(), fill=MASK_FILL)

    async def virtual(
        self,
        tiff: ArtifactObject,
        *,
        steps: Sequence[RasterTransformStep] = (),
        masks: Sequence[RasterMask] = (),
    ) -> ArtifactObject:
        raster = VirtualRaster(
            source=Ref[TiffFile].model_validate(tiff.ref().model_dump()),
            steps=list(steps),
            masks=list(masks),
        )
        return await self.add(
            ArtifactObject(
                workspace_id=WS,
                artifact_type="image.virtual_raster",
                schema_version=1,
                content_type="application/json",
                inline_payload=cast(JsonObject, raster.model_dump(mode="json")),
            )
        )

    async def mosaic(self, *sheets: ArtifactObject) -> ArtifactObject:
        layer = GeoMapLayer(
            title="Sheets",
            source=GeoRasterMosaicSource(artifacts=[sheet.ref() for sheet in sheets]),
            style=GeoRasterStyle(),
        )
        payload = cast(JsonObject, layer.model_dump(mode="json"))
        content = json.dumps(payload, sort_keys=True).encode()
        return await self.add(
            ArtifactObject(
                workspace_id=WS,
                artifact_type="geo.map_layer",
                schema_version=1,
                content_type="application/json",
                storage_backend="inline",
                inline_payload=payload,
                byte_size=len(content),
                sha256=sha256(content).hexdigest(),
            )
        )

    async def draw(self, layer: ArtifactObject) -> GeoTileRead | None:
        z, x, y = TILE
        return await self.tiles.load_raster_tile(layer, workspace_id=WS, z=z, x=x, y=y)


@pytest.fixture
def sheets() -> Sheets:
    return Sheets(SheetTiler())


async def test_masked_upper_sheet_shows_the_lower_sheet_through(
    sheets: Sheets,
) -> None:
    lower = await sheets.tiff("lower.tif", RED)
    upper = await sheets.virtual(
        await sheets.tiff("upper.tif", GREEN), masks=[await sheets.west_half_mask()]
    )
    layer = await sheets.mosaic(lower, upper)

    tile = await sheets.draw(layer)

    assert tile is not None
    image = open_image(tile.content)
    assert rgba(image, *KEPT) == (*GREEN, 255)
    # The mask's fill color sits behind transparent pixels and never shows.
    assert rgba(image, *MASKED) == (*RED, 255)
    assert tile.content_type == "image/png"
    assert tile.etag == f'"{sha256(tile.content).hexdigest()}"'
    assert sheets.tiler.mosaics == []


async def test_opaque_upper_sheet_covers_a_masked_lower_sheet(sheets: Sheets) -> None:
    lower = await sheets.virtual(
        await sheets.tiff("lower.tif", RED), masks=[await sheets.west_half_mask()]
    )
    upper = await sheets.tiff("upper.tif", GREEN)
    layer = await sheets.mosaic(lower, upper)

    tile = await sheets.draw(layer)

    assert tile is not None
    image = open_image(tile.content)
    assert rgba(image, *KEPT) == (*GREEN, 255)
    assert rgba(image, *MASKED) == (*GREEN, 255)


async def test_filtered_upper_sheet_keeps_its_transparency(sheets: Sheets) -> None:
    lower = await sheets.tiff("lower.tif", RED)
    upper = await sheets.virtual(
        await sheets.tiff("upper.tif", (*GREEN, 0)), steps=[grayscale()]
    )
    opaque = await sheets.virtual(
        await sheets.tiff("opaque.tif", GREEN), steps=[grayscale()]
    )

    see_through = await sheets.draw(await sheets.mosaic(lower, upper))
    covered = await sheets.draw(await sheets.mosaic(lower, opaque))

    assert see_through is not None
    assert rgba(open_image(see_through.content), *KEPT) == (*RED, 255)
    assert covered is not None
    red, green, blue, alpha = rgba(open_image(covered.content), *KEPT)
    assert red == green == blue
    assert alpha == 255


async def test_virtual_sheets_without_edits_are_mosaicked_by_the_tiler(
    sheets: Sheets,
) -> None:
    lower = await sheets.tiff("lower.tif", RED)
    upper = await sheets.virtual(await sheets.tiff("upper.tif", GREEN))
    layer = await sheets.mosaic(lower, upper)

    tile = await sheets.draw(layer)

    assert tile is not None
    assert tile.content == b"mosaic"
    assert sheets.tiler.mosaics == [[("lower.tif", 0), ("upper.tif", 0)]]
    assert sheets.tiler.single == []


async def test_a_sheet_the_tiler_cannot_find_is_skipped(sheets: Sheets) -> None:
    lower = await sheets.tiff("lower.tif", RED)
    upper = await sheets.virtual(
        await sheets.tiff("upper.tif", GREEN), steps=[grayscale()]
    )
    layer = await sheets.mosaic(lower, upper)
    sheets.tiler.missing = {"upper.tif"}

    lower_only = await sheets.draw(layer)
    sheets.tiler.missing = {"lower.tif", "upper.tif"}
    nothing = await sheets.draw(layer)

    assert lower_only is not None
    assert rgba(open_image(lower_only.content), *KEPT) == (*RED, 255)
    assert nothing is None


async def test_at_most_four_sheets_are_drawn_at_once() -> None:
    tiler = HeldTiler()
    sheets = Sheets(tiler)
    stack = [
        await sheets.virtual(
            await sheets.tiff(f"{index}.tif", (index * 20,) * 3), steps=[grayscale()]
        )
        for index in range(9)
    ]
    layer = await sheets.mosaic(*stack)

    drawing = asyncio.create_task(sheets.draw(layer))
    await tiler.four_active.wait()
    tiler.release.set()
    tile = await drawing

    assert tiler.peak == 4
    assert len(tiler.single) == 9
    assert tile is not None
    assert rgba(open_image(tile.content), *KEPT) == (160, 160, 160, 255)


async def test_descriptor_and_tilejson_use_the_masked_bounds(sheets: Sheets) -> None:
    masked = await sheets.virtual(
        await sheets.tiff("masked.tif", GREEN), masks=[await sheets.west_half_mask()]
    )
    layer = await sheets.mosaic(masked)

    descriptor = await sheets.geo.load_geo_render(layer, workspace_id=WS)
    tilejson = await sheets.tiles.load_raster_tilejson(layer, workspace_id=WS)

    west_half = (10.0, 40.0, 10.5, 41.0)
    assert_close_sequence(descriptor.initial_bounds, west_half)
    assert_close_sequence(tilejson.bounds, west_half)


def test_a_tile_that_is_not_an_image_cannot_be_composited() -> None:
    bottom = encode_png(Image.new("RGB", (256, 256), RED))

    with pytest.raises(WorkbenchOperationError, match="composite"):
        composite_tiles([bottom, b"not an image"])
