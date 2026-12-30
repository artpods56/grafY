"""In-memory render service, artifact seeds and PNG checks."""

import asyncio
import json
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from typing import cast
from unittest.mock import Mock
from uuid import UUID, uuid4

from grafy_api.adapters.tiler import HttpTiler
from grafy_api.adapters.wms import WmsTileClient
from grafy_api.features.artifacts.availability import ArtifactAvailability
from grafy_api.features.artifacts.content import ArtifactContentService
from grafy_api.features.artifacts.geo.service import ArtifactGeoService
from grafy_api.features.artifacts.geo.tiles import ArtifactGeoTileService
from grafy_api.features.artifacts.images.service import ArtifactImageService
from grafy_api.features.artifacts.source.service import ArtifactSourceViewService
from grafy_api.features.artifacts.tables.service import ArtifactTableService
from grafy_api.features.artifacts.thumbnails.service import ArtifactThumbnailService
from grafy_api.features.renders.contracts import ArtifactRegionViewService
from grafy_api.features.renders.resolution.wms import UnderlayLimits
from grafy_api.features.renders.service import HeadlessRenderService
from grafy_api.features.reviews.table_page import ReviewTablePages
from grafy_api.features.runs.contracts import InstanceStateSnapshot
from grafy_api.features.view_sessions.contracts import (
    ViewInspection,
    ViewSessionCreateRequest,
    ViewSessionPanePatch,
    ViewSessionPatchRequest,
)
from grafy_api.features.view_sessions.rules import open_inspection, update_inspection
from grafy_api.ports.tiler import (
    ImageInfoResponse,
    ImageProxyError,
    TiffSource,
    TileExtension,
    TilerImage,
    TilerPort,
    TilerWindow,
)
from grafy_api.ports.wms import GeoTileRead, WmsPort, WmsSource
from grafy_api.shared.failures import ArtifactContentUnavailableError
from grafy_core.artifacts import ArtifactObject, ArtifactTypeKey, JsonObject
from grafy_core.artifacts.collections import (
    JSON_COLLECTIONS_STORAGE_FORMAT,
    JsonCollection,
    save_json_collections,
)
from grafy_core.contracts.table import TABLE_DATA, Table, TableColumn, TableValueType
from grafy_core.domain.artifact_outputs import ArtifactOutputValue
from grafy_core.domain.collaboration import ProjectHead
from grafy_core.domain.graph_documents import (
    GraphPresentationViewPane,
    ProjectView,
)
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.project import CanvasDocument
from grafy_core.kernel.results import StoredResult
from grafy_core.kernel.state import InstanceState
from grafy_core.ports.storage import SaveFileCommand
from grafy_core.runtime.artifact_values import ArtifactFiles
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_shared.config.tiler import TilerConfig
from grafy_storage import LocalFileObjectStore
from grafy_workbench.table.persistence import table_artifact
from PIL import Image
from pydantic import HttpUrl, SecretStr

from apps.api.tests.features.renders.render_documents import (
    GEO_ID,
    IMAGE_ID,
    PROJECT_ID,
    TABLE_ID,
    TABLE_REF,
    TEXT_ID,
    WORKSPACE_ID,
    make_document,
)


async def add_artifact(uow: InMemoryUnitOfWork, artifact: ArtifactObject) -> None:
    async with uow as entered:
        await entered.artifacts.add(artifact)
        await entered.commit()


async def seed_table(
    uow: InMemoryUnitOfWork, storage: LocalFileObjectStore, *, rows: int = 50
) -> ArtifactObject:
    table = Table(
        columns=[
            TableColumn(id="name", title="Name", value_type=TableValueType.TEXT),
            TableColumn(
                id="pop", title="Population", value_type=TableValueType.INTEGER
            ),
        ],
        rows=[{"name": f"city-{index}", "pop": 1000 + index} for index in range(rows)],
    )
    encoded = await table_artifact().write(
        table, ArtifactFiles(storage=storage, bucket="test", workspace_id=WORKSPACE_ID)
    )
    assert encoded.stored is not None
    artifact = ArtifactObject(
        workspace_id=WORKSPACE_ID,
        artifact_type=TABLE_DATA.key.id,
        schema_version=TABLE_DATA.key.schema_version,
        content_type=encoded.content_type,
        bucket=encoded.stored.bucket,
        object_key=encoded.stored.path,
        byte_size=encoded.byte_size,
        sha256=encoded.sha256,
        metadata=encoded.metadata,
        id=TABLE_ID,
    )
    await add_artifact(uow, artifact)
    return artifact


def _feature(lon: float, lat: float, name: str) -> JsonObject:
    return cast(
        JsonObject,
        {
            "type": "Feature",
            "geometry": {"type": "Point", "coordinates": [lon, lat]},
            "properties": {"name": name},
        },
    )


async def seed_geo(
    uow: InMemoryUnitOfWork,
    storage: LocalFileObjectStore,
    *,
    count: int = 3,
) -> ArtifactObject:
    features = [
        _feature(2.0 + 0.1 * index, 48.0 + 0.1 * index, f"p{index}")
        for index in range(count)
    ]
    bounds = (2.0, 48.0, 2.0 + 0.1 * max(0, count - 1), 48.0 + 0.1 * max(0, count - 1))
    stored = await save_json_collections(
        storage,
        bucket="test",
        artifact_type=_GEO_TYPE_KEY,
        collections=[JsonCollection(id="features", items=features)],
        metadata=cast(
            JsonObject,
            {
                "kind": "geo.feature_collection",
                "crs": "EPSG:4326",
                "source_name": "points",
                "bounds": list(bounds),
            },
        ),
        node_id="features",
        workspace_id=WORKSPACE_ID,
    )
    # The stored byte size is the canonical GeoJSON's, which the loader verifies.
    logical_content = json.dumps(
        {
            "type": "FeatureCollection",
            "crs": "EPSG:4326",
            "features": features,
            "source_name": "points",
            "bounds": bounds,
        },
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    artifact = ArtifactObject(
        workspace_id=WORKSPACE_ID,
        artifact_type="geo.feature_collection",
        schema_version=1,
        content_type="application/geo+json",
        bucket=stored.bucket,
        object_key=stored.manifest_path,
        byte_size=len(logical_content),
        sha256=sha256(logical_content).hexdigest(),
        metadata=cast(
            JsonObject,
            {
                "storage_format": JSON_COLLECTIONS_STORAGE_FORMAT,
                "feature_count": count,
                "manifest_byte_size": stored.manifest_byte_size,
                "manifest_sha256": stored.manifest_sha256,
                "bounds": list(bounds),
                "source_name": "points",
            },
        ),
        id=GEO_ID,
    )
    await add_artifact(uow, artifact)
    return artifact


_GEO_TYPE_KEY = ArtifactTypeKey("geo.feature_collection", 1)


def png_bytes(width: int = 200, height: int = 100) -> bytes:
    image = Image.new("RGB", (width, height), (200, 30, 30))
    for x in range(0, width, 10):
        for y in range(0, height, 10):
            image.putpixel((x, y), (10, 120, 200))
    buffer = BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def solid_png_bytes(width: int, height: int, color: tuple[int, int, int]) -> bytes:
    image = Image.new("RGB", (width, height), color)
    buffer = BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


async def seed_image(
    uow: InMemoryUnitOfWork,
    storage: LocalFileObjectStore,
    *,
    width: int = 200,
    height: int = 100,
) -> ArtifactObject:
    content = png_bytes(width, height)
    digest = sha256(content).hexdigest()
    stored = await storage.save(
        SaveFileCommand(
            bucket="test",
            path=f"files/png/{digest}",
            stream=BytesIO(content),
            content_type="image/png",
            metadata={"artifact_kind": "file.png", "sha256": digest},
            allow_overwrite=True,
        )
    )
    artifact = ArtifactObject(
        workspace_id=WORKSPACE_ID,
        artifact_type="file.png",
        schema_version=1,
        content_type="image/png",
        bucket=stored.bucket,
        object_key=stored.path,
        byte_size=stored.byte_size,
        sha256=stored.sha256,
        metadata={},
        id=IMAGE_ID,
    )
    await add_artifact(uow, artifact)
    return artifact


async def seed_text(uow: InMemoryUnitOfWork) -> ArtifactObject:
    artifact = ArtifactObject(
        workspace_id=WORKSPACE_ID,
        artifact_type="scalar.text",
        schema_version=1,
        content_type="application/json",
        storage_backend="inline",
        inline_payload=cast(JsonObject, {"value": "hello world"}),
        byte_size=None,
        sha256=None,
        metadata={},
        id=TEXT_ID,
    )
    await add_artifact(uow, artifact)
    return artifact


async def seed_feature_map_layer(
    uow: InMemoryUnitOfWork,
    *,
    layer_id: UUID,
    source: ArtifactObject,
    title: str = "Points",
    visible: bool = True,
) -> ArtifactObject:
    artifact = ArtifactObject(
        workspace_id=WORKSPACE_ID,
        artifact_type="geo.map_layer",
        schema_version=1,
        content_type="application/json",
        storage_backend="inline",
        inline_payload=cast(
            JsonObject,
            {
                "title": title,
                "visible": visible,
                "opacity": 1.0,
                "min_zoom": 0,
                "max_zoom": 22,
                "source": {
                    "kind": "feature_collection",
                    "artifact": source.ref().model_dump(mode="json"),
                },
                "style": {"kind": "vector"},
            },
        ),
        byte_size=None,
        sha256=None,
        metadata={},
        id=layer_id,
    )
    await add_artifact(uow, artifact)
    return artifact


async def seed_wms_map_layer(
    uow: InMemoryUnitOfWork,
    *,
    layer_id: UUID,
    bounds: tuple[float, float, float, float] = (2.0, 48.0, 2.2, 48.2),
    min_zoom: int = 0,
    max_zoom: int = 22,
    opacity: float = 1.0,
    visible: bool = True,
    title: str = "Ortho",
    service_layer: str = "ortho",
) -> ArtifactObject:
    artifact = ArtifactObject(
        workspace_id=WORKSPACE_ID,
        artifact_type="geo.map_layer",
        schema_version=1,
        content_type="application/json",
        storage_backend="inline",
        inline_payload=cast(
            JsonObject,
            {
                "title": title,
                "visible": visible,
                "opacity": opacity,
                "min_zoom": min_zoom,
                "max_zoom": max_zoom,
                "source": {
                    "kind": "wms",
                    "url": "https://wms.example.com/maps",
                    "layer": service_layer,
                    "version": "1.3.0",
                    "format": "image/png",
                    "bounds": list(bounds),
                    "attribution": "Example WMS",
                },
                "style": {"kind": "raster"},
            },
        ),
        byte_size=None,
        sha256=None,
        metadata={},
        id=layer_id,
    )
    await add_artifact(uow, artifact)
    return artifact


async def seed_tiff(
    uow: InMemoryUnitOfWork, *, artifact_id: UUID, key: str
) -> ArtifactObject:
    artifact = ArtifactObject(
        workspace_id=WORKSPACE_ID,
        artifact_type="file.tiff",
        schema_version=1,
        content_type="image/tiff",
        bucket="test",
        object_key=key,
        byte_size=4,
        sha256=sha256(key.encode()).hexdigest(),
        metadata={"original_filename": key},
        id=artifact_id,
    )
    await add_artifact(uow, artifact)
    return artifact


async def seed_mosaic_map_layer(
    uow: InMemoryUnitOfWork, *, layer_id: UUID, sources: list[ArtifactObject]
) -> ArtifactObject:
    artifact = ArtifactObject(
        workspace_id=WORKSPACE_ID,
        artifact_type="geo.map_layer",
        schema_version=1,
        content_type="application/json",
        storage_backend="inline",
        inline_payload=cast(
            JsonObject,
            {
                "title": "Sheets",
                "source": {
                    "kind": "raster_mosaic",
                    "artifacts": [
                        source.ref().model_dump(mode="json") for source in sources
                    ],
                },
                "style": {"kind": "raster"},
            },
        ),
        byte_size=None,
        sha256=None,
        metadata={},
        id=layer_id,
    )
    await add_artifact(uow, artifact)
    return artifact


async def seed_map_document(
    uow: InMemoryUnitOfWork,
    *,
    document_id: UUID,
    layers: list[ArtifactObject],
    initial_bounds: tuple[float, float, float, float] | None = None,
) -> ArtifactObject:
    artifact = ArtifactObject(
        workspace_id=WORKSPACE_ID,
        artifact_type="geo.map_document",
        schema_version=1,
        content_type="application/json",
        storage_backend="inline",
        inline_payload=cast(
            JsonObject,
            {
                "layers": [layer.ref().model_dump(mode="json") for layer in layers],
                "basemap": "openstreetmap",
                "initial_bounds": initial_bounds,
            },
        ),
        byte_size=None,
        sha256=None,
        metadata={},
        id=document_id,
    )
    await add_artifact(uow, artifact)
    return artifact


class FakeWmsPort:
    """Serves solid-color PNG tiles and records every requested tile."""

    def __init__(
        self,
        *,
        color: tuple[int, int, int] = (200, 30, 30),
        error: str | None = None,
        empty: bool = False,
    ) -> None:
        self.requests: list[tuple[int, int, int]] = []
        self._color = color
        self._error = error
        self._empty = empty

    async def fetch_tile(
        self, source: WmsSource, *, z: int, x: int, y: int
    ) -> GeoTileRead:
        del source
        self.requests.append((z, x, y))
        if self._error is not None:
            raise ArtifactContentUnavailableError(self._error)
        content = b"" if self._empty else solid_png_bytes(256, 256, self._color)
        return GeoTileRead(content=content, content_type="image/png", etag=None)

    async def close(self) -> None:
        return None


class HangingWmsPort(FakeWmsPort):
    """Never answers one service layer after its first ``answered`` tiles."""

    def __init__(self, *, hanging_layer: str = "ortho", answered: int = 0) -> None:
        super().__init__()
        self.hanging = 0
        self.cancelled = 0
        self._hanging_layer = hanging_layer
        self._answered = answered

    async def fetch_tile(
        self, source: WmsSource, *, z: int, x: int, y: int
    ) -> GeoTileRead:
        tile = await super().fetch_tile(source, z=z, x=x, y=y)
        if source.layer != self._hanging_layer:
            return tile
        if self._answered > 0:
            self._answered -= 1
            return tile
        self.hanging += 1
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            self.cancelled += 1
            raise
        return tile


class SheetTiler(TilerPort):
    """Georeferenced sheets of one solid color each, named by object key."""

    def __init__(
        self,
        sheets: dict[
            str, tuple[tuple[float, float, float, float], tuple[int, int, int]]
        ],
    ) -> None:
        self.geo_tiles: list[tuple[str, int, int, int]] = []
        self._sheets = sheets

    async def info(self, source: TiffSource) -> ImageInfoResponse:
        bounds, _ = self._sheets[source.key]
        return ImageInfoResponse(
            width=1024,
            height=1024,
            page_count=1,
            has_alpha=True,
            tile_size=256,
            min_level=0,
            max_level=10,
            tile_format="png",
            georeferenced=True,
            bounds_wgs84=bounds,
        )

    async def geo_tile(
        self, source: TiffSource, *, z: int, x: int, y: int, extension: TileExtension
    ) -> TilerImage:
        del extension
        self.geo_tiles.append((source.key, z, x, y))
        _, color = self._sheets[source.key]
        return TilerImage(solid_png_bytes(256, 256, color), "image/png")

    async def geo_mosaic_tile(
        self,
        sources: Sequence[TiffSource],
        *,
        z: int,
        x: int,
        y: int,
        extension: TileExtension,
    ) -> TilerImage:
        return await self.geo_tile(sources[-1], z=z, x=x, y=y, extension=extension)

    async def tile(
        self, source: TiffSource, *, z: int, x: int, y: int, extension: TileExtension
    ) -> TilerImage:
        raise ImageProxyError(502, "Tiler is down")

    async def thumbnail(self, source: TiffSource, *, edge: int) -> TilerImage:
        raise ImageProxyError(502, "Tiler is down")

    async def read_window(
        self, source: TiffSource, *, col: int, row: int, width: int, height: int
    ) -> TilerWindow:
        raise ImageProxyError(502, "Tiler is down")

    async def close(self) -> None:
        return None


@dataclass(frozen=True, slots=True)
class Harness:
    service: HeadlessRenderService
    uow: InMemoryUnitOfWork
    storage: LocalFileObjectStore
    document: CanvasDocument
    head: ProjectHead


def make_service(
    tmp_path: Path,
    *,
    concurrent_renders: int = 2,
    acquire_timeout: float = 0.5,
    timeout: float = 15.0,
    slots: asyncio.Semaphore | None = None,
    wms: WmsPort | None = None,
    tiler: TilerPort | None = None,
    underlay_limits: UnderlayLimits | None = None,
    artifact_regions: ArtifactRegionViewService | None = None,
) -> Harness:
    tiler_config = TilerConfig.model_construct(
        tiler_url=None if tiler is None else HttpUrl("http://tiler"),
        tiler_shared_key=None if tiler is None else SecretStr("k" * 64),
    )
    uow = InMemoryUnitOfWork()
    storage = LocalFileObjectStore(tmp_path / "objects")
    content = ArtifactContentService(uow, storage)
    tables = ArtifactTableService(uow, storage)
    availability = ArtifactAvailability(uow)
    geo = ArtifactGeoService(
        uow,
        storage,
        availability=availability,
        tiler=tiler,
        tiler_config=tiler_config,
    )
    geo_tiles = ArtifactGeoTileService(
        uow,
        storage,
        availability=availability,
        wms=wms if wms is not None else WmsTileClient(),
        tiler=tiler,
        tiler_config=tiler_config,
    )
    images = ArtifactImageService(
        uow, tiler_config, tiler if tiler is not None else HttpTiler(tiler_config)
    )
    source_views = ArtifactSourceViewService(uow, storage, images)
    thumbnails = ArtifactThumbnailService(uow, storage, images)
    service = HeadlessRenderService(
        reviews=ReviewTablePages(tables, storage),
        content=content,
        tables=tables,
        geo=geo,
        geo_tiles=geo_tiles,
        source_views=source_views,
        thumbnails=thumbnails,
        artifact_regions=artifact_regions if artifact_regions is not None else Mock(),
        concurrent_renders=concurrent_renders,
        acquire_timeout=acquire_timeout,
        timeout=timeout,
        slots=slots,
        underlay_limits=underlay_limits,
    )
    document = make_document()
    return Harness(
        service=service,
        uow=uow,
        storage=storage,
        document=document,
        head=ProjectHead(
            workspace_id=WORKSPACE_ID,
            project_id=PROJECT_ID,
            room_epoch=uuid4(),
            collaboration_sequence=1,
            checkpoint_sequence=1,
            checkpoint_revision=1,
            name="demo",
            document=make_document(),
        ),
    )


class FakeRuns:
    """Instance results keyed by node id; a port lookup happens on the result."""

    def __init__(self, results: dict[str, StoredResult]) -> None:
        self._results = results

    async def instance_states(
        self, *, workspace_id: UUID, project_id: UUID
    ) -> list[InstanceStateSnapshot]:
        return [
            InstanceStateSnapshot(
                key=InstanceKey(
                    project_id=str(project_id), call_path=(), node_id=node_id
                ),
                state=InstanceState.FRESH,
                fingerprint="fp",
            )
            for node_id in self._results
        ]

    async def instance_result(
        self, *, workspace_id: UUID, project_id: UUID, key: InstanceKey
    ) -> tuple[InstanceStateSnapshot, StoredResult | None]:
        del workspace_id, project_id
        snapshot = InstanceStateSnapshot(
            key=key, state=InstanceState.FRESH, fingerprint="fp"
        )
        return snapshot, self._results.get(key.node_id)


def table_result() -> StoredResult:
    outputs: dict[str, ArtifactOutputValue] = {"out": TABLE_REF}
    return StoredResult(
        fingerprint="fp",
        outputs=outputs,
        created_at=datetime.now(UTC),
    )


def decode(png: bytes) -> Image.Image:
    with Image.open(BytesIO(png)) as opened:
        opened.load()  # pyright: ignore[reportUnknownMemberType]
        return opened.convert("RGB").copy()


def non_uniform(image: Image.Image) -> bool:
    colors = image.getcolors(maxcolors=10_000_000)
    return colors is None or len(colors) > 1


def view_of(document: CanvasDocument, view_id: str) -> ProjectView:
    view = next(v for v in document.views if v.id == view_id)
    return view


def pane_of(view: ProjectView, pane_id: str) -> GraphPresentationViewPane:
    return next(p for p in view.panes if p.id == pane_id)


def make_inspection(
    view: ProjectView,
    *,
    active_pane_id: str | None = None,
    patches: tuple[ViewSessionPanePatch, ...] = (),
) -> ViewInspection:
    inspection = open_inspection(
        view,
        ViewSessionCreateRequest(view_id=view.id, active_pane_id=active_pane_id),
    )
    revision = inspection.state.revision
    for patch in patches:
        inspection = update_inspection(
            inspection,
            ViewSessionPatchRequest(
                expected_revision=revision,
                panes=(patch,),
            ),
        )
        revision = inspection.state.revision
    return inspection
