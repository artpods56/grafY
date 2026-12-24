"""Resolve tile metadata and serve feature and raster requests."""

import asyncio
from collections.abc import Mapping, Sequence
from hashlib import sha256
from typing import Any
from uuid import UUID

from grafy_core.artifacts import ArtifactObject
from grafy_core.nodes.context import UserFacingNodeError
from grafy_core.ports.artifacts import UnitOfWorkPort
from grafy_core.ports.storage import FileStoragePort
from grafy_core.raster.masks import (
    CompiledGeoMask,
    MaskRelation,
    RasterMaskCompiler,
)
from grafy_core.raster.transforms import (
    RasterTransform,
    is_virtual_raster_artifact,
    resolve_raster_steps,
)
from grafy_core.spatial.contracts import (
    GEO_MAP_LAYER_ARTIFACT_TYPE,
    RASTER_SOURCE_ARTIFACT_TYPES,
    GeoMapLayer,
)
from grafy_shared.config.tiler import TilerConfig
from pydantic import ValidationError

from grafy_api.features.artifacts.availability import ArtifactAvailability
from grafy_api.features.artifacts.errors import GeoRasterTileNotFoundError
from grafy_api.features.artifacts.geo.contracts import (
    GeoExactFeatureResponse,
    GeoRasterTileJsonResponse,
)
from grafy_api.features.artifacts.geo.raster_masks import (
    RasterMaskCache,
)
from grafy_api.features.artifacts.geo.sources import (
    MAX_CONCURRENT_VIRTUAL_SOURCES,
    ResolvedGeoRaster,
    bounds_union,
    load_geo_raster_info,
    load_mosaic_infos,
    resolve_exact_artifacts,
)
from grafy_api.features.artifacts.geo.tiff import (
    TIFF_ARTIFACT_TYPE,
    bounds_intersect_tile,
    fit_min_zoom,
    load_geo_tiff,
    require_raster_tiler,
    tiff_title,
)
from grafy_api.ports.tiler import ImageProxyError, TilerPort
from grafy_api.ports.wms import GeoTileRead, WmsPort
from grafy_api.shared.failures import (
    ArtifactContentUnavailableError,
    WorkbenchOperationError,
)

from grafy_api.features.artifacts.geo.feature_data import GeoFeatureReader
from grafy_api.features.artifacts.geo.tile_rendering import (
    composite_tiles,
    in_xyz_grid,
    render_geo_mosaic_tile,
    render_geo_tile,
    render_virtual_tile_image,
)


class ArtifactGeoTileService:
    def __init__(
        self,
        uow: UnitOfWorkPort,
        storage: FileStoragePort,
        *,
        availability: ArtifactAvailability,
        wms: WmsPort,
        tiler: TilerPort | None = None,
        tiler_config: TilerConfig | None = None,
        raster_transforms: Mapping[tuple[str, int], RasterTransform[Any]] | None = None,
        raster_mask_compiler: RasterMaskCompiler | None = None,
        mask_cache: RasterMaskCache | None = None,
    ) -> None:
        self._uow = uow
        self._feature_reader = GeoFeatureReader(storage)
        self._availability = availability
        self._wms = wms
        self._tiler = tiler
        self._tiler_config = tiler_config
        self._raster_transforms: Mapping[tuple[str, int], RasterTransform[Any]] = (
            dict(raster_transforms) if raster_transforms is not None else {}
        )
        self._mask_cache: RasterMaskCache | None = (
            mask_cache
            if mask_cache is not None
            else RasterMaskCache(uow, storage, raster_mask_compiler)
        )

    async def get(
        self,
        workspace_id: UUID,
        artifact_id: UUID,
    ) -> ArtifactObject | None:
        async with self._uow as uow:
            return await uow.artifacts.get(workspace_id, artifact_id)

    async def load_exact_feature(
        self,
        artifact: ArtifactObject,
        feature_index: int,
    ) -> GeoExactFeatureResponse | None:
        return await self._feature_reader.load_exact_feature(artifact, feature_index)

    async def load_feature_geojson(
        self,
        artifact: ArtifactObject,
        *,
        include_indices: bool = False,
    ) -> bytes:
        """The stored features of one collection, as the GeoJSON a map draws."""
        return await self._feature_reader.load_feature_geojson(
            artifact, include_indices=include_indices
        )

    async def load_raster_tilejson(
        self,
        artifact: ArtifactObject,
        *,
        workspace_id: UUID,
    ) -> GeoRasterTileJsonResponse:
        if artifact.schema_version != 1:
            raise WorkbenchOperationError(
                f"Artifact {artifact.id} is not a supported raster source"
            )
        tile_url = (
            f"/v1/workspaces/{artifact.workspace_id}/artifacts/{artifact.id}"
            "/geo/raster/{z}/{x}/{y}.png"
        )
        if artifact.artifact_type == TIFF_ARTIFACT_TYPE or is_virtual_raster_artifact(
            artifact
        ):
            tiler = require_raster_tiler(self._tiler, self._tiler_config)
            resolved = await load_geo_raster_info(
                artifact,
                workspace_id=workspace_id,
                uow=self._uow,
                tiler=tiler,
                mask_cache=self._mask_cache,
            )
            minzoom = fit_min_zoom(resolved.bounds)
            return GeoRasterTileJsonResponse(
                name=tiff_title(resolved.root),
                tiles=[tile_url],
                bounds=resolved.bounds,
                minzoom=minzoom,
                maxzoom=max(minzoom, resolved.info.max_zoom),
            )
        if artifact.artifact_type != GEO_MAP_LAYER_ARTIFACT_TYPE:
            raise WorkbenchOperationError(
                f"Artifact {artifact.id} is not a supported raster source"
            )
        try:
            layer = GeoMapLayer.model_validate(artifact.inline_payload)
        except ValidationError as exc:
            raise ArtifactContentUnavailableError(
                f"Could not read map layer artifact {artifact.id}"
            ) from exc
        if layer.source.kind == "feature_collection":
            raise WorkbenchOperationError(
                f"Map layer artifact {artifact.id} is not a raster layer"
            )
        if layer.source.kind == "raster_mosaic":
            tiler = require_raster_tiler(self._tiler, self._tiler_config)
            sources = await load_mosaic_infos(
                self._availability,
                layer.source.artifacts,
                tiler,
                context=f"Map layer artifact {artifact.id}",
                workspace_id=workspace_id,
                uow=self._uow,
                mask_cache=self._mask_cache,
            )
            bounds = bounds_union([source.bounds for source in sources])
            assert bounds is not None
            # The union can be wider than any one sheet, so fit it as a whole.
            natural_min_zoom = min(
                fit_min_zoom(bounds), *(source.info.min_zoom for source in sources)
            )
            natural_max_zoom = max(source.info.max_zoom for source in sources)
            # Clamp the advertised range to the layer's configured zooms so
            # TileJSON never offers a z the tile endpoint would reject.
            minzoom = min(max(layer.min_zoom, natural_min_zoom), layer.max_zoom)
            maxzoom = max(min(layer.max_zoom, natural_max_zoom), layer.min_zoom)
            return GeoRasterTileJsonResponse(
                name=layer.title,
                tiles=[tile_url],
                bounds=bounds,
                minzoom=minzoom,
                maxzoom=maxzoom,
            )
        if layer.source.kind == "raster_scan":
            source_artifact = (
                await resolve_exact_artifacts(
                    self._availability,
                    [layer.source.artifact],
                    expected_type=RASTER_SOURCE_ARTIFACT_TYPES,
                    context=f"Map layer artifact {artifact.id}",
                    workspace_id=workspace_id,
                )
            )[0]
            tiler = require_raster_tiler(self._tiler, self._tiler_config)
            resolved = await load_geo_raster_info(
                source_artifact,
                workspace_id=workspace_id,
                uow=self._uow,
                tiler=tiler,
                mask_cache=self._mask_cache,
            )
            natural_min_zoom = fit_min_zoom(resolved.bounds)
            # Clamp the advertised range to the layer's configured zooms so
            # TileJSON never offers a z the tile endpoint would reject. A tight
            # mask can shrink the bounds until the natural min zoom passes the
            # source's max zoom, so maxzoom never drops below minzoom.
            minzoom = min(max(layer.min_zoom, natural_min_zoom), layer.max_zoom)
            maxzoom = max(minzoom, min(layer.max_zoom, resolved.info.max_zoom))
            return GeoRasterTileJsonResponse(
                name=layer.title,
                tiles=[tile_url],
                bounds=resolved.bounds,
                minzoom=minzoom,
                maxzoom=maxzoom,
            )
        return GeoRasterTileJsonResponse(
            name=layer.title,
            tiles=[tile_url],
            bounds=layer.source.bounds,
            minzoom=layer.min_zoom,
            maxzoom=layer.max_zoom,
            attribution=layer.source.attribution,
        )

    async def _render_virtual_geo_tile(
        self,
        artifact: ArtifactObject,
        *,
        workspace_id: UUID,
        z: int,
        x: int,
        y: int,
    ) -> GeoTileRead | None:
        if not in_xyz_grid(z, x, y):
            return None
        tiler = require_raster_tiler(self._tiler, self._tiler_config)
        resolved = await load_geo_raster_info(
            artifact,
            workspace_id=workspace_id,
            uow=self._uow,
            tiler=tiler,
            mask_cache=self._mask_cache,
        )
        return await self._render_resolved_tile(
            tiler, resolved, workspace_id=workspace_id, z=z, x=x, y=y
        )

    async def _render_mosaic_tile(
        self,
        tiler: TilerPort,
        sources: Sequence[ResolvedGeoRaster],
        *,
        workspace_id: UUID,
        z: int,
        x: int,
        y: int,
    ) -> GeoTileRead | None:
        """Composite the sources that overlap one tile, bottom to top."""
        overlapping = [
            source
            for source in sources
            if bounds_intersect_tile(source.bounds, z=z, x=x, y=y)
        ]
        if not overlapping:
            return None
        if not any(source.steps or source.page_masks for source in overlapping):
            tiffs = [source.info.source for source in overlapping]
            if len(tiffs) == 1:
                return await render_geo_tile(tiler, tiffs[0], z=z, x=x, y=y)
            return await render_geo_mosaic_tile(tiler, tiffs, z=z, x=x, y=y)

        # The tiler knows nothing of steps and masks, so the sheets are drawn
        # one by one and composited here.
        renders = asyncio.Semaphore(MAX_CONCURRENT_VIRTUAL_SOURCES)

        async def render(source: ResolvedGeoRaster) -> GeoTileRead | None:
            async with renders:
                return await self._render_resolved_tile(
                    tiler, source, workspace_id=workspace_id, z=z, x=x, y=y
                )

        try:
            async with asyncio.TaskGroup() as group:
                tasks = [group.create_task(render(source)) for source in overlapping]
            rendered = [task.result() for task in tasks]
        except BaseExceptionGroup as exc_group:
            # Match asyncio.gather semantics: propagate the first failure while
            # the TaskGroup has already cancelled and settled the sibling tasks.
            raise exc_group.exceptions[0] from None
        drawn = [tile for tile in rendered if tile is not None]
        if not drawn:
            return None
        if len(drawn) == 1:
            return drawn[0]
        content = await asyncio.to_thread(
            composite_tiles, [tile.content for tile in drawn]
        )
        return GeoTileRead(
            content=content,
            content_type="image/png",
            etag=f'"{sha256(content).hexdigest()}"',
        )

    async def _render_resolved_tile(
        self,
        tiler: TilerPort,
        resolved: ResolvedGeoRaster,
        *,
        workspace_id: UUID,
        z: int,
        x: int,
        y: int,
    ) -> GeoTileRead | None:
        """Draw one raster's tile with its deferred steps and masks applied."""
        try:
            if resolved.steps:
                resolve_raster_steps(resolved.steps, self._raster_transforms)
        except UserFacingNodeError as exc:
            raise WorkbenchOperationError(str(exc)) from exc

        relation: MaskRelation | None = None
        geo_mask: CompiledGeoMask | None = None
        if resolved.page_masks:
            if self._mask_cache is None:
                raise WorkbenchOperationError("Spatial raster masking is unavailable")
            try:
                geo_mask = await self._mask_cache.geo_mask(
                    workspace_id=workspace_id,
                    masks=resolved.page_masks,
                )
                relation = geo_mask.classify_xyz_tile(z, x, y)
            except UserFacingNodeError as exc:
                raise WorkbenchOperationError(str(exc)) from exc
            if relation == "disjoint":
                return None

        tile = await render_geo_tile(
            tiler,
            resolved.info.source,
            z=z,
            x=x,
            y=y,
        )
        if tile is None:
            return None
        if not resolved.steps and (not resolved.page_masks or relation == "inside"):
            return tile
        try:
            out_bytes = await asyncio.to_thread(
                render_virtual_tile_image,
                tile.content,
                steps=resolved.steps,
                transforms=self._raster_transforms,
                geo_mask=geo_mask if relation == "intersects" else None,
                z=z,
                x=x,
                y=y,
                scale=1.0 / (1 << max(0, resolved.info.max_zoom - z)),
            )
        except UserFacingNodeError as exc:
            raise WorkbenchOperationError(str(exc)) from exc
        if out_bytes is None:
            return None
        return GeoTileRead(
            content=out_bytes,
            content_type="image/png",
            etag=f'"{sha256(out_bytes).hexdigest()}"',
        )

    async def load_raster_tile(
        self,
        artifact: ArtifactObject,
        *,
        workspace_id: UUID,
        z: int,
        x: int,
        y: int,
    ) -> GeoTileRead | None:
        """Render one XYZ tile from stored sources, on demand."""
        if artifact.schema_version != 1:
            raise WorkbenchOperationError(
                f"Artifact {artifact.id} is not a supported raster source"
            )
        try:
            if is_virtual_raster_artifact(artifact):
                return await self._render_virtual_geo_tile(
                    artifact,
                    workspace_id=workspace_id,
                    z=z,
                    x=x,
                    y=y,
                )
            if artifact.artifact_type == TIFF_ARTIFACT_TYPE:
                tiler = require_raster_tiler(self._tiler, self._tiler_config)
                info = await load_geo_tiff(artifact, tiler)
                return await render_geo_tile(tiler, info.source, z=z, x=x, y=y)
            if artifact.artifact_type != GEO_MAP_LAYER_ARTIFACT_TYPE:
                raise WorkbenchOperationError(
                    f"Artifact {artifact.id} is not a supported raster source"
                )
            layer = GeoMapLayer.model_validate(artifact.inline_payload)
            if z < layer.min_zoom or z > layer.max_zoom:
                raise GeoRasterTileNotFoundError("Raster tile not found")
            if layer.source.kind == "feature_collection":
                raise WorkbenchOperationError(
                    f"Map layer artifact {artifact.id} is not a raster layer"
                )
            if layer.source.kind == "raster_mosaic":
                if not in_xyz_grid(z, x, y):
                    return None
                tiler = require_raster_tiler(self._tiler, self._tiler_config)
                sources = await load_mosaic_infos(
                    self._availability,
                    layer.source.artifacts,
                    tiler,
                    context=f"Map layer artifact {artifact.id}",
                    workspace_id=workspace_id,
                    uow=self._uow,
                    mask_cache=self._mask_cache,
                )
                return await self._render_mosaic_tile(
                    tiler, sources, workspace_id=workspace_id, z=z, x=x, y=y
                )
            if layer.source.kind == "raster_scan":
                source_artifact = (
                    await resolve_exact_artifacts(
                        self._availability,
                        [layer.source.artifact],
                        expected_type=RASTER_SOURCE_ARTIFACT_TYPES,
                        context=f"Map layer artifact {artifact.id}",
                        workspace_id=workspace_id,
                    )
                )[0]
                if is_virtual_raster_artifact(source_artifact):
                    return await self._render_virtual_geo_tile(
                        source_artifact,
                        workspace_id=workspace_id,
                        z=z,
                        x=x,
                        y=y,
                    )
                tiler = require_raster_tiler(self._tiler, self._tiler_config)
                info = await load_geo_tiff(source_artifact, tiler)
                return await render_geo_tile(tiler, info.source, z=z, x=x, y=y)
            if not in_xyz_grid(z, x, y):
                raise GeoRasterTileNotFoundError("Raster tile not found")
            return await self._wms.fetch_tile(layer.source, z=z, x=x, y=y)
        except (ImageProxyError, WorkbenchOperationError):
            raise
        except UserFacingNodeError as exc:
            raise WorkbenchOperationError(str(exc)) from exc
        except Exception as exc:
            raise ArtifactContentUnavailableError(
                f"Could not load raster tile {z}/{x}/{y} for artifact {artifact.id}"
            ) from exc
