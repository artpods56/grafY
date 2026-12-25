"""Build map render descriptors for a single artifact or a set of layers."""

import asyncio
from uuid import UUID

from grafy_core.artifacts import ArtifactObject
from grafy_core.ports.artifacts import UnitOfWorkPort
from grafy_core.ports.storage import FileStoragePort
from grafy_core.raster.masks import RasterMaskCompiler
from grafy_core.raster.transforms import (
    is_virtual_raster_artifact,
)
from grafy_core.spatial.artifacts import infer_feature_property_fields
from grafy_core.spatial.contracts import (
    GEO_MAP_DOCUMENT_ARTIFACT_TYPE,
    GEO_MAP_LAYER_ARTIFACT_TYPE,
    MAP_DOCUMENT_LAYER_ARTIFACT_TYPES,
    BasemapKind,
    GeoBounds,
    GeoMapDocument,
)
from grafy_core.spatial.styles import GeoRasterStyle, GeoVectorStyle
from grafy_shared.config.tiler import TilerConfig

from grafy_api.features.artifacts.availability import (
    ArtifactAvailability,
)
from grafy_api.features.artifacts.contracts import (
    ArtifactExactMatchRow,
)
from grafy_api.features.artifacts.errors import GeoRenderArtifactNotFoundError
from grafy_api.features.artifacts.geo.contracts import (
    GeoFeatureQueryResponse,
    GeoJsonRenderSourceResponse,
    GeoPropertyFieldResponse,
    GeoRasterRenderSourceResponse,
    GeoRenderLayerResponse,
    GeoRenderResponse,
    GpkgLayersResponse,
)
from grafy_api.features.artifacts.geo.feature_data import load_geojson_file_collection
from grafy_api.features.artifacts.geo.geopackage import load_gpkg_layers
from grafy_api.features.artifacts.geo.raster_masks import RasterMaskCache
from grafy_api.features.artifacts.geo.tiff import (
    TIFF_ARTIFACT_TYPE,
    require_raster_tiler,
    tiff_title,
)
from grafy_api.ports.tiler import ImageProxyError, TilerPort
from grafy_api.shared.failures import (
    ArtifactContentUnavailableError,
    WorkbenchOperationError,
)

from grafy_api.features.artifacts.geo.queries import FeatureQueries
from grafy_api.features.artifacts.geo.render_layers import (
    RenderLayerResolver,
    feature_render_layer,
)
from grafy_api.features.artifacts.geo.sources import (
    GEOJSON_FILE_ARTIFACT_TYPE,
    GEO_FEATURE_COLLECTION_ARTIFACT_TYPE,
    bounds_union,
    load_geo_raster_info,
    resolve_exact_artifacts,
)


MAX_CONCURRENT_GPKG_INSPECTIONS = 2
"""Each inspection holds a temporary copy of up to the GeoPackage size limit."""


class ArtifactGeoService:
    """Builds map render descriptors and linked feature queries."""

    def __init__(
        self,
        uow: UnitOfWorkPort,
        storage: FileStoragePort,
        *,
        availability: ArtifactAvailability,
        tiler: TilerPort | None = None,
        tiler_config: TilerConfig | None = None,
        raster_mask_compiler: RasterMaskCompiler | None = None,
        mask_cache: RasterMaskCache | None = None,
    ) -> None:
        self._uow = uow
        self._storage = storage
        self._queries = FeatureQueries(uow, storage, availability)
        self._availability = availability
        self._tiler = tiler
        self._tiler_config = tiler_config
        self._gpkg_inspections = asyncio.Semaphore(MAX_CONCURRENT_GPKG_INSPECTIONS)
        self._mask_cache = (
            mask_cache
            if mask_cache is not None
            else RasterMaskCache(uow, storage, raster_mask_compiler)
        )
        self._render_layers = RenderLayerResolver(
            uow,
            availability=availability,
            tiler=tiler,
            tiler_config=tiler_config,
            mask_cache=self._mask_cache,
        )

    async def get(
        self,
        workspace_id: UUID,
        artifact_id: UUID,
    ) -> ArtifactObject | None:
        async with self._uow as uow:
            return await uow.artifacts.get(workspace_id, artifact_id)

    async def load_gpkg_layers(
        self,
        workspace_id: UUID,
        artifact_id: UUID,
    ) -> GpkgLayersResponse:
        artifact = await self.get(workspace_id, artifact_id)
        if artifact is None:
            raise GeoRenderArtifactNotFoundError(f"Artifact {artifact_id} not found")
        async with self._gpkg_inspections:
            return await load_gpkg_layers(artifact, self._storage)

    async def query_geo_features(
        self,
        artifact: ArtifactObject,
        rows: list[ArtifactExactMatchRow],
        *,
        workspace_id: UUID,
    ) -> GeoFeatureQueryResponse:
        return await self._queries.query_geo_features(
            artifact, rows, workspace_id=workspace_id
        )

    async def load_combined_geo_render(
        self,
        artifact_ids: list[UUID],
        *,
        workspace_id: UUID,
        basemap: BasemapKind,
    ) -> GeoRenderResponse:
        async with self._uow as uow:
            artifacts = await uow.artifacts.get_many(workspace_id, artifact_ids)
        ordered_artifacts: list[ArtifactObject] = []
        for artifact_id in artifact_ids:
            if (artifact := artifacts.get(artifact_id)) is None:
                raise GeoRenderArtifactNotFoundError(
                    f"Artifact {artifact_id} not found"
                )
            ordered_artifacts.append(artifact)

        layers: list[GeoRenderLayerResponse] = []
        layer_ids: set[str] = set()
        bounds: list[GeoBounds] = []
        for artifact in ordered_artifacts:
            descriptor = await self.load_geo_render(artifact, workspace_id=workspace_id)
            if descriptor.initial_bounds is not None:
                bounds.append(descriptor.initial_bounds)
            for layer in descriptor.layers:
                if layer.id in layer_ids:
                    layer = layer.model_copy(update={"id": f"{layer.id}:{len(layers)}"})
                layer_ids.add(layer.id)
                layers.append(layer)
        return GeoRenderResponse(
            artifact_id=artifact_ids[0],
            kind="map_document",
            basemap=basemap,
            initial_bounds=bounds_union(bounds),
            layers=layers,
        )

    async def load_geo_render(
        self,
        artifact: ArtifactObject,
        *,
        workspace_id: UUID,
    ) -> GeoRenderResponse:
        if artifact.schema_version != 1:
            raise WorkbenchOperationError(
                f"Artifact {artifact.id} is not a supported geo artifact"
            )
        try:
            if artifact.artifact_type == GEOJSON_FILE_ARTIFACT_TYPE:
                collection = await load_geojson_file_collection(artifact, self._storage)
                property_fields = await asyncio.to_thread(
                    infer_feature_property_fields, collection.features
                )
                fields = [
                    GeoPropertyFieldResponse(
                        id=field.id, title=field.title, value_type=field.value_type
                    )
                    for field in property_fields
                ]
                feature_layer = GeoRenderLayerResponse(
                    id=str(artifact.id),
                    title=collection.source_name,
                    visible=True,
                    opacity=1.0,
                    min_zoom=0,
                    max_zoom=22,
                    source=GeoJsonRenderSourceResponse(
                        artifact_id=artifact.id,
                        data_url=(
                            f"/v1/workspaces/{artifact.workspace_id}/artifacts/"
                            f"{artifact.id}/geo/features.geojson"
                        ),
                        bounds=collection.bounds,
                        feature_count=len(collection.features),
                        fields=fields,
                    ),
                    style=GeoVectorStyle(),
                )
                return GeoRenderResponse(
                    artifact_id=artifact.id,
                    kind="feature_collection",
                    basemap="openstreetmap",
                    initial_bounds=collection.bounds,
                    layers=[feature_layer],
                )
            if artifact.artifact_type == GEO_FEATURE_COLLECTION_ARTIFACT_TYPE:
                name = artifact.metadata.get("source_name")
                feature_layer = feature_render_layer(
                    artifact,
                    layer_id=str(artifact.id),
                    title=name if isinstance(name, str) and name else "Features",
                    visible=True,
                    opacity=1.0,
                    min_zoom=0,
                    max_zoom=22,
                    style=GeoVectorStyle(),
                )
                return GeoRenderResponse(
                    artifact_id=artifact.id,
                    kind="feature_collection",
                    basemap="openstreetmap",
                    initial_bounds=feature_layer.source.bounds,
                    layers=[feature_layer],
                )
            if (
                artifact.artifact_type == TIFF_ARTIFACT_TYPE
                or is_virtual_raster_artifact(artifact)
            ):
                tiler = require_raster_tiler(self._tiler, self._tiler_config)
                resolved = await load_geo_raster_info(
                    artifact,
                    workspace_id=workspace_id,
                    uow=self._uow,
                    tiler=tiler,
                    mask_cache=self._mask_cache,
                )
                raster_layer = GeoRenderLayerResponse(
                    id=str(artifact.id),
                    title=tiff_title(resolved.root),
                    visible=True,
                    opacity=1.0,
                    min_zoom=0,
                    max_zoom=22,
                    source=GeoRasterRenderSourceResponse(
                        artifact_id=artifact.id,
                        tilejson_url=(
                            f"/v1/workspaces/{artifact.workspace_id}/artifacts/"
                            f"{artifact.id}/geo/raster/tilejson.json"
                        ),
                        bounds=resolved.bounds,
                    ),
                    style=GeoRasterStyle(),
                )
                return GeoRenderResponse(
                    artifact_id=artifact.id,
                    kind="raster_scan",
                    basemap="openstreetmap",
                    initial_bounds=raster_layer.source.bounds,
                    layers=[raster_layer],
                )
            if artifact.artifact_type == GEO_MAP_LAYER_ARTIFACT_TYPE:
                resolved = await self._render_layers.resolve(
                    artifact,
                    workspace_id=workspace_id,
                )
                layers = [resolved.layer]
                return GeoRenderResponse(
                    artifact_id=artifact.id,
                    kind="map_layer",
                    basemap="openstreetmap",
                    initial_bounds=resolved.bounds,
                    layers=layers,
                )
            if artifact.artifact_type == GEO_MAP_DOCUMENT_ARTIFACT_TYPE:
                document = GeoMapDocument.model_validate(artifact.inline_payload)
                layer_artifacts = await resolve_exact_artifacts(
                    self._availability,
                    document.layers,
                    expected_type=MAP_DOCUMENT_LAYER_ARTIFACT_TYPES,
                    context=f"Map document artifact {artifact.id}",
                    workspace_id=workspace_id,
                )
                document_layers: list[GeoRenderLayerResponse] = []
                layer_bounds: list[GeoBounds] = []
                for layer_artifact in layer_artifacts:
                    if layer_artifact.artifact_type == GEO_MAP_LAYER_ARTIFACT_TYPE:
                        resolved = await self._render_layers.resolve(
                            layer_artifact,
                            workspace_id=workspace_id,
                        )
                        layer = resolved.layer
                        bounds = resolved.bounds
                    else:
                        # Features and rasters connected directly draw as they
                        # do on their own, with the default style.
                        rendered = await self.load_geo_render(
                            layer_artifact,
                            workspace_id=workspace_id,
                        )
                        layer = rendered.layers[0]
                        bounds = rendered.initial_bounds
                    document_layers.append(layer)
                    if bounds is not None:
                        layer_bounds.append(bounds)
                effective_bounds = document.initial_bounds
                if effective_bounds is None:
                    effective_bounds = bounds_union(layer_bounds)
                return GeoRenderResponse(
                    artifact_id=artifact.id,
                    kind="map_document",
                    basemap=document.basemap,
                    initial_bounds=effective_bounds,
                    layers=document_layers,
                )
        except (ImageProxyError, WorkbenchOperationError):
            raise
        except Exception as exc:
            raise ArtifactContentUnavailableError(
                f"Could not build render descriptor for artifact {artifact.id}"
            ) from exc
        raise WorkbenchOperationError(
            f"Artifact {artifact.id} is not a supported geo artifact"
        )
