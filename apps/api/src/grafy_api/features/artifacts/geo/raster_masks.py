"""Spatial raster-mask loading, compilation, caching, and image helpers."""

import asyncio
from collections import OrderedDict
from collections.abc import Sequence
from dataclasses import dataclass
from functools import lru_cache, partial
from io import BytesIO
from typing import Any, Protocol
from uuid import UUID

from grafy_core.artifacts import ArtifactObject
from grafy_core.contracts.ocr import PixelAffine
from grafy_core.nodes.context import UserFacingNodeError
from grafy_core.ports.artifacts import UnitOfWorkPort
from grafy_core.ports.storage import FileStoragePort
from grafy_core.raster.masks import (
    CompiledGeoMask,
    CompiledPixelMask,
    RasterMaskCompiler,
)
from grafy_core.raster.transforms import RasterMask, masks_digest
from grafy_core.spatial.contracts import (
    GeoFeatureCollection,
    GeoStoredFeatureCollectionMetadata,
)
from grafy_core.spatial.storage import load_feature_collection
from PIL import Image


@dataclass(frozen=True, slots=True)
class CompiledPixelMaskEntry:
    mask: CompiledPixelMask
    affine: PixelAffine
    crs: str
    page_width: int
    page_height: int


class _MaskSource(Protocol):
    @property
    def sha256(self) -> str: ...

    @property
    def page(self) -> int: ...


class _MaskInfo(Protocol):
    @property
    def width(self) -> int: ...

    @property
    def height(self) -> int: ...


class _MaskPlacement(Protocol):
    @property
    def affine(self) -> PixelAffine | None: ...

    @property
    def crs(self) -> str | None: ...


class _MaskWindow(Protocol):
    @property
    def placement(self) -> _MaskPlacement: ...


class _MaskTiler(Protocol):
    async def info(self, source: Any) -> _MaskInfo: ...

    async def read_window(
        self,
        source: Any,
        *,
        col: int,
        row: int,
        width: int,
        height: int,
    ) -> _MaskWindow: ...


def shifted_affine(affine: PixelAffine, *, col: int, row: int) -> PixelAffine:
    a, b, c, d, e, f = affine
    return (
        a,
        b,
        a * col + b * row + c,
        d,
        e,
        d * col + e * row + f,
    )


@lru_cache(maxsize=64)
def empty_transparent_png(
    width: int, height: int, *, fill: tuple[int, int, int]
) -> bytes:
    image = Image.new("RGBA", (width, height), (*fill, 0))
    buffer = BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


@lru_cache(maxsize=64)
def solid_fill_jpeg(width: int, height: int, *, fill: tuple[int, int, int]) -> bytes:
    image = Image.new("RGB", (width, height), fill)
    buffer = BytesIO()
    image.save(buffer, format="JPEG", quality=90)
    return buffer.getvalue()


def apply_alpha_mask_to_image(
    image: Image.Image,
    mask_alpha: Image.Image,
    *,
    fill: tuple[int, int, int],
) -> Image.Image:
    rgba = image.convert("RGBA")
    return Image.composite(rgba, Image.new("RGBA", rgba.size, (*fill, 0)), mask_alpha)


def apply_alpha_mask_to_png(
    png: bytes, mask_alpha: Image.Image, *, fill: tuple[int, int, int]
) -> bytes:
    try:
        with Image.open(BytesIO(png)) as opened:
            masked = apply_alpha_mask_to_image(opened, mask_alpha, fill=fill)
            buffer = BytesIO()
            masked.save(buffer, format="PNG")
            return buffer.getvalue()
    except (OSError, Image.DecompressionBombError):
        raise UserFacingNodeError(
            "Could not apply the spatial raster mask to the image"
        ) from None


async def _mask_artifacts(
    uow: UnitOfWorkPort,
    workspace_id: UUID,
    masks: Sequence[RasterMask],
) -> list[tuple[ArtifactObject, int]]:
    artifact_ids = {mask.features.artifact_id for mask in masks}
    artifacts = await uow.artifacts.get_many(workspace_id, artifact_ids)
    found: list[tuple[ArtifactObject, int]] = []
    for mask in masks:
        artifact_id = mask.features.artifact_id
        artifact = artifacts.get(artifact_id)
        if artifact is None or artifact.workspace_id != workspace_id:
            raise UserFacingNodeError(
                f"Raster mask artifact {artifact_id} was not found"
            )
        if not artifact.ref().matches(mask.features):
            raise UserFacingNodeError(
                f"Raster mask artifact {artifact_id} does not match its reference"
            )
        if (
            artifact.artifact_type != "geo.feature_collection"
            or artifact.schema_version != 1
        ):
            raise UserFacingNodeError(
                f"Raster mask artifact {artifact_id} is not a geo.feature_collection@1 artifact"
            )
        feature_count = artifact.metadata.get("feature_count")
        if (
            not isinstance(feature_count, int)
            or isinstance(feature_count, bool)
            or feature_count < 0
        ):
            raise UserFacingNodeError(
                f"Raster mask artifact {artifact_id} has invalid feature_count metadata"
            )
        found.append((artifact, feature_count))
    return found


async def load_mask_layers(
    uow: UnitOfWorkPort,
    storage: FileStoragePort,
    workspace_id: UUID,
    masks: Sequence[RasterMask],
) -> list[tuple[GeoFeatureCollection, RasterMask]]:
    """Read the masks' artifact rows, then their features from storage.

    The rows are read in a unit of work entered here and left before any file
    is read, so pass `uow` without entering it.
    """
    async with uow:
        artifacts = await _mask_artifacts(uow, workspace_id, masks)
    layers: list[tuple[GeoFeatureCollection, RasterMask]] = []
    for mask, (artifact, feature_count) in zip(masks, artifacts, strict=True):
        try:
            loaded = await load_feature_collection(
                artifact,
                storage,
                feature_count=feature_count,
                metadata_type=GeoStoredFeatureCollectionMetadata,
                payload_type=GeoFeatureCollection,
            )
        except UserFacingNodeError:
            raise
        except Exception as exc:
            raise UserFacingNodeError(
                f"Could not load raster mask artifact {artifact.id}"
            ) from exc
        layers.append((loaded.payload, mask))
    return layers


_PixelCacheKey = tuple[UUID, str, int, str]
_GeoCacheKey = tuple[UUID, str]


class RasterMaskCache:
    def __init__(
        self,
        uow: UnitOfWorkPort,
        storage: FileStoragePort | None,
        compiler: RasterMaskCompiler | None = None,
        *,
        max_entries: int = 64,
    ) -> None:
        self._uow = uow
        self._storage = storage
        self._compiler = compiler
        self._max_entries = max_entries
        self._pixel_cache: OrderedDict[_PixelCacheKey, CompiledPixelMaskEntry] = (
            OrderedDict()
        )
        self._geo_cache: OrderedDict[_GeoCacheKey, CompiledGeoMask] = OrderedDict()
        self._pixel_tasks: dict[
            _PixelCacheKey, asyncio.Task[CompiledPixelMaskEntry]
        ] = {}
        self._geo_tasks: dict[_GeoCacheKey, asyncio.Task[CompiledGeoMask]] = {}

    @property
    def revision(self) -> str | None:
        return (
            self._compiler.implementation_revision
            if self._compiler is not None
            else None
        )

    def _dependencies(self) -> tuple[RasterMaskCompiler, FileStoragePort]:
        if self._compiler is None or self._storage is None:
            raise UserFacingNodeError("Spatial raster masking is unavailable")
        return self._compiler, self._storage

    def _remember_pixel(
        self, key: _PixelCacheKey, value: CompiledPixelMaskEntry
    ) -> None:
        if self._max_entries <= 0:
            return
        self._pixel_cache[key] = value
        self._pixel_cache.move_to_end(key)
        while len(self._pixel_cache) > self._max_entries:
            self._pixel_cache.popitem(last=False)

    def _remember_geo(self, key: _GeoCacheKey, value: CompiledGeoMask) -> None:
        if self._max_entries <= 0:
            return
        self._geo_cache[key] = value
        self._geo_cache.move_to_end(key)
        while len(self._geo_cache) > self._max_entries:
            self._geo_cache.popitem(last=False)

    def _pixel_done(
        self, key: _PixelCacheKey, task: asyncio.Task[CompiledPixelMaskEntry]
    ) -> None:
        if self._pixel_tasks.get(key) is task:
            del self._pixel_tasks[key]
        try:
            task.exception()
        except asyncio.CancelledError:
            pass

    def _geo_done(self, key: _GeoCacheKey, task: asyncio.Task[CompiledGeoMask]) -> None:
        if self._geo_tasks.get(key) is task:
            del self._geo_tasks[key]
        try:
            task.exception()
        except asyncio.CancelledError:
            pass

    async def _build_pixel_mask(
        self,
        *,
        workspace_id: UUID,
        source: _MaskSource,
        masks: Sequence[RasterMask],
        tiler: _MaskTiler,
    ) -> CompiledPixelMaskEntry:
        compiler, storage = self._dependencies()
        info = await tiler.info(source)
        origin = await tiler.read_window(source, col=0, row=0, width=1, height=1)
        affine = origin.placement.affine
        crs = origin.placement.crs
        if affine is None or crs is None:
            raise UserFacingNodeError("The raster is not georeferenced")
        layers = await load_mask_layers(self._uow, storage, workspace_id, masks)
        mask = await asyncio.to_thread(
            compiler.compile_pixel_mask,
            layers,
            affine=affine,
            crs=crs,
            page_width=info.width,
            page_height=info.height,
        )
        return CompiledPixelMaskEntry(
            mask=mask,
            affine=affine,
            crs=crs,
            page_width=info.width,
            page_height=info.height,
        )

    async def pixel_mask(
        self,
        *,
        workspace_id: UUID,
        source: _MaskSource,
        masks: Sequence[RasterMask],
        tiler: _MaskTiler,
    ) -> CompiledPixelMaskEntry:
        self._dependencies()
        key = (
            workspace_id,
            source.sha256,
            source.page,
            masks_digest(masks, mask_revision=self.revision),
        )
        cached = self._pixel_cache.get(key)
        if cached is not None:
            self._pixel_cache.move_to_end(key)
            return cached

        task = self._pixel_tasks.get(key)
        if task is None:
            task = asyncio.create_task(
                self._build_pixel_mask(
                    workspace_id=workspace_id,
                    source=source,
                    masks=masks,
                    tiler=tiler,
                )
            )
            self._pixel_tasks[key] = task
            task.add_done_callback(partial(self._pixel_done, key))
        entry = await asyncio.shield(task)
        self._remember_pixel(key, entry)
        return entry

    async def _build_geo_mask(
        self, *, workspace_id: UUID, masks: Sequence[RasterMask]
    ) -> CompiledGeoMask:
        compiler, storage = self._dependencies()
        layers = await load_mask_layers(self._uow, storage, workspace_id, masks)
        return await asyncio.to_thread(compiler.compile_geo_mask, layers)

    async def geo_mask(
        self, *, workspace_id: UUID, masks: Sequence[RasterMask]
    ) -> CompiledGeoMask:
        self._dependencies()
        key = (workspace_id, masks_digest(masks, mask_revision=self.revision))
        cached = self._geo_cache.get(key)
        if cached is not None:
            self._geo_cache.move_to_end(key)
            return cached

        task = self._geo_tasks.get(key)
        if task is None:
            task = asyncio.create_task(
                self._build_geo_mask(workspace_id=workspace_id, masks=masks)
            )
            self._geo_tasks[key] = task
            task.add_done_callback(partial(self._geo_done, key))
        mask = await asyncio.shield(task)
        self._remember_geo(key, mask)
        return mask


__all__ = [
    "CompiledPixelMaskEntry",
    "RasterMaskCache",
    "apply_alpha_mask_to_image",
    "apply_alpha_mask_to_png",
    "empty_transparent_png",
    "load_mask_layers",
    "shifted_affine",
    "solid_fill_jpeg",
]
