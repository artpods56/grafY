"""Resolve workspace-scoped map sources, raster mosaics and their bounds."""

import asyncio
from collections.abc import Collection
from contextlib import nullcontext
from dataclasses import dataclass
from typing import cast
from uuid import UUID

from grafy_core.artifacts import ArtifactObject, ArtifactRef
from grafy_core.nodes.context import UserFacingNodeError
from grafy_core.ports.artifacts import UnitOfWorkPort
from grafy_core.raster.transforms import (
    RasterMask,
    RasterTransformStep,
    VirtualRaster,
    is_virtual_raster_artifact,
)
from grafy_core.spatial.contracts import (
    MOSAIC_RASTER_SOURCE_ARTIFACT_TYPES,
    GeoBounds,
)
from pydantic import ValidationError

from grafy_api.features.artifacts.availability import (
    ArtifactAvailability,
    ArtifactReferenceError,
)
from grafy_api.features.artifacts.geo.raster_masks import RasterMaskCache
from grafy_api.features.artifacts.geo.tiff import (
    TIFF_ARTIFACT_TYPE,
    GeoTiffInfo,
    load_geo_tiff,
)
from grafy_api.ports.tiler import TilerPort
from grafy_api.shared.failures import (
    ArtifactContentUnavailableError,
    WorkbenchOperationError,
)

GEO_FEATURE_COLLECTION_ARTIFACT_TYPE = "geo.feature_collection"
GEO_MAP_LAYER_ARTIFACT_TYPE = "geo.map_layer"
GEO_MAP_DOCUMENT_ARTIFACT_TYPE = "geo.map_document"
MAX_CONCURRENT_VIRTUAL_SOURCES = 4
"""How many virtual rasters of one mosaic are read or rendered at once."""


@dataclass(frozen=True, slots=True)
class ResolvedGeoRaster:
    """A physical TIFF and the deferred operations applied to it."""

    root: ArtifactObject
    info: GeoTiffInfo
    bounds: GeoBounds
    steps: tuple[RasterTransformStep, ...]
    page_masks: tuple[RasterMask, ...]


def bounds_union(
    bounds_values: list[tuple[float, float, float, float]],
) -> tuple[float, float, float, float] | None:
    if not bounds_values:
        return None
    return (
        min(bounds[0] for bounds in bounds_values),
        min(bounds[1] for bounds in bounds_values),
        max(bounds[2] for bounds in bounds_values),
        max(bounds[3] for bounds in bounds_values),
    )


def feature_count(artifact: ArtifactObject) -> int:
    count = artifact.metadata.get("feature_count")
    if not isinstance(count, int) or isinstance(count, bool) or count < 0:
        raise ArtifactContentUnavailableError(
            f"Feature collection artifact {artifact.id} has invalid "
            "feature_count metadata"
        )
    return count


def collection_bounds(artifact: ArtifactObject) -> GeoBounds | None:
    """Footprint recorded when a feature collection was written, if it had one."""
    value = artifact.metadata.get("bounds")
    if not isinstance(value, list):
        return None
    items = cast(list[object], value)
    if len(items) != 4:
        return None
    numbers: list[float] = []
    for item in items:
        if isinstance(item, bool) or not isinstance(item, int | float):
            return None
        numbers.append(float(item))
    west, south, east, north = numbers
    return (west, south, east, north)


async def resolve_exact_artifacts(
    availability: ArtifactAvailability,
    refs: list[ArtifactRef],
    *,
    expected_type: str | Collection[str],
    context: str,
    workspace_id: UUID,
) -> list[ArtifactObject]:
    allowed_types = (
        [expected_type] if isinstance(expected_type, str) else list(expected_type)
    )
    for ref in refs:
        if ref.artifact_type not in allowed_types or ref.schema_version != 1:
            expected = " or ".join(f"{name}@1" for name in allowed_types)
            raise ArtifactContentUnavailableError(
                f"{context} references {ref.artifact_type}@{ref.schema_version}, "
                f"expected {expected}"
            )
    batch = await availability.load(workspace_id, refs)
    try:
        return list(batch.resolve_refs(refs, context=context))
    except ArtifactReferenceError as exc:
        if exc.reason == "missing":
            raise ArtifactContentUnavailableError(str(exc)) from exc
        raise ArtifactContentUnavailableError(
            f"{context} reference for artifact {exc.reference.artifact_id} does not "
            "match the repository artifact"
        ) from exc


async def load_mosaic_infos(
    availability: ArtifactAvailability,
    refs: list[ArtifactRef],
    tiler: TilerPort,
    *,
    context: str,
    workspace_id: UUID,
    uow: UnitOfWorkPort,
    mask_cache: RasterMaskCache | None,
) -> list[ResolvedGeoRaster]:
    """A mosaic's resolved sources, bottom to top, all in one Workspace."""
    artifacts = await resolve_exact_artifacts(
        availability,
        refs,
        expected_type=MOSAIC_RASTER_SOURCE_ARTIFACT_TYPES,
        context=context,
        workspace_id=workspace_id,
    )
    # Each virtual raster reads its root TIFF in a transaction of its own, so a
    # full mosaic must not take a connection per sheet.
    transactions = asyncio.Semaphore(MAX_CONCURRENT_VIRTUAL_SOURCES)

    async def load(artifact: ArtifactObject) -> ResolvedGeoRaster:
        limit = transactions if is_virtual_raster_artifact(artifact) else nullcontext()
        async with limit:
            return await load_geo_raster_info(
                artifact,
                workspace_id=workspace_id,
                uow=uow,
                tiler=tiler,
                mask_cache=mask_cache,
            )

    try:
        async with asyncio.TaskGroup() as group:
            tasks = [group.create_task(load(artifact)) for artifact in artifacts]
        return [task.result() for task in tasks]
    except BaseExceptionGroup as exc_group:
        # Match asyncio.gather semantics: propagate the first failure while
        # the TaskGroup has already cancelled and settled the sibling tasks.
        raise exc_group.exceptions[0] from None


async def load_geo_raster_info(
    artifact: ArtifactObject,
    *,
    workspace_id: UUID,
    uow: UnitOfWorkPort,
    tiler: TilerPort,
    mask_cache: RasterMaskCache | None,
) -> ResolvedGeoRaster:
    """Resolve a stored TIFF or virtual raster to its physical source."""

    if artifact.artifact_type == TIFF_ARTIFACT_TYPE:
        info = await load_geo_tiff(artifact, tiler)
        return ResolvedGeoRaster(
            root=artifact,
            info=info,
            bounds=info.bounds,
            steps=(),
            page_masks=(),
        )
    if not is_virtual_raster_artifact(artifact):
        raise WorkbenchOperationError(
            f"Artifact {artifact.id} is not a supported raster source"
        )
    if artifact.inline_payload is None:
        raise WorkbenchOperationError(
            f"Virtual raster artifact {artifact.id} has no payload"
        )
    try:
        virtual = VirtualRaster.model_validate(artifact.inline_payload)
    except ValidationError as exc:
        raise WorkbenchOperationError(
            f"Virtual raster artifact {artifact.id} has an invalid payload"
        ) from exc

    async with uow as uow:
        root = await uow.artifacts.get(workspace_id, virtual.source.artifact_id)
    if root is None:
        raise ArtifactContentUnavailableError(
            f"Virtual raster source {virtual.source.artifact_id} was not found"
        )
    if root.artifact_type != TIFF_ARTIFACT_TYPE or root.schema_version != 1:
        raise ArtifactContentUnavailableError(
            f"Virtual raster source {root.id} is not a file.tiff@1 artifact"
        )

    target_page = virtual.window.page if virtual.window is not None else 0
    info = await load_geo_tiff(root, tiler, page=target_page)
    page_masks = tuple(mask for mask in virtual.masks if mask.page == target_page)
    bounds = info.bounds
    if page_masks:
        if mask_cache is None:
            raise WorkbenchOperationError("Spatial raster masking is unavailable")
        try:
            geo_mask = await mask_cache.geo_mask(
                workspace_id=workspace_id,
                masks=page_masks,
            )
            clipped = geo_mask.clip_bounds_wgs84(info.bounds)
        except UserFacingNodeError as exc:
            raise WorkbenchOperationError(str(exc)) from exc
        if clipped is not None:
            bounds = clipped
    return ResolvedGeoRaster(
        root=root,
        info=info,
        bounds=bounds,
        steps=tuple(virtual.steps),
        page_masks=page_masks,
    )
