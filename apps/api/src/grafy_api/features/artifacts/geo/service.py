"""Build map render descriptors for a single artifact or a set of layers."""

from dataclasses import dataclass
from typing import cast
from uuid import UUID

from grafy_core.artifacts import ArtifactObject
from grafy_core.egress import validated_public_destination
from grafy_core.ports.artifacts import UnitOfWorkPort
from grafy_core.ports.storage import FileStoragePort
from grafy_core.raster_masks import RasterMaskCompiler
from grafy_core.raster_transforms import (
    is_virtual_raster_artifact,
)
from grafy_core.spatial_contracts import BasemapKind, GeoBounds
from grafy_shared.config.tiler import TilerConfig

from grafy_api.features.artifacts.availability import (
    ArtifactAvailability,
)
from grafy_api.features.artifacts.contracts import (
    ArtifactExactMatchRow,
)
from grafy_api.features.artifacts.errors import GeoRenderArtifactNotFoundError
from grafy_api.features.artifacts.geo.contracts import (
    GeoCategorizedPointStyle,
    GeoFeatureQueryResponse,
    GeoJsonRenderSourceResponse,
    GeoMapDocumentPayload,
    GeoMapLayerPayload,
    GeoPropertyFieldResponse,
    GeoRasterRenderSourceResponse,
    GeoRasterStyle,
    GeoRenderLayerResponse,
    GeoRenderResponse,
    GeoVectorStyle,
)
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

from .queries import FeatureQueries
from .sources import (
    GEO_FEATURE_COLLECTION_ARTIFACT_TYPE,
    GEO_MAP_DOCUMENT_ARTIFACT_TYPE,
    GEO_MAP_LAYER_ARTIFACT_TYPE,
    RASTER_SOURCE_TYPES,
    bounds_union,
    collection_bounds,
    feature_count,
    load_geo_raster_info,
    load_mosaic_infos,
    resolve_exact_artifacts,
)


@dataclass(frozen=True, slots=True)
class _ResolvedRenderLayer:
    """One map layer's rendered layer and footprint."""

    layer: GeoRenderLayerResponse
    bounds: GeoBounds | None


def _feature_render_layer(
    artifact: ArtifactObject,
    *,
    layer_id: str,
    title: str,
    visible: bool,
    opacity: float,
    min_zoom: int,
    max_zoom: int,
    style: GeoVectorStyle | GeoCategorizedPointStyle,
) -> GeoRenderLayerResponse:
    """A stored feature collection drawn by the browser from its GeoJSON.

    The descriptor names the collection; the browser fetches the stored
    features when it draws them. Nothing is derived when the collection is
    written.
    """
    # The property columns recorded when the collection was written, so a card
    # linked to the map can offer them as selection fields.
    invalid_fields = (
        f"Feature collection artifact {artifact.id} has invalid "
        "property_fields metadata"
    )
    stored_fields = artifact.metadata.get("property_fields", [])
    if not isinstance(stored_fields, list):
        raise ArtifactContentUnavailableError(invalid_fields)
    try:
        fields = [
            GeoPropertyFieldResponse.model_validate(field)
            for field in cast(list[object], stored_fields)
        ]
    except ValueError as exc:
        raise ArtifactContentUnavailableError(invalid_fields) from exc
    return GeoRenderLayerResponse(
        id=layer_id,
        title=title,
        visible=visible,
        opacity=opacity,
        min_zoom=min_zoom,
        max_zoom=max_zoom,
        source=GeoJsonRenderSourceResponse(
            artifact_id=artifact.id,
            data_url=(
                f"/v1/workspaces/{artifact.workspace_id}/artifacts/"
                f"{artifact.id}/geo/features.geojson"
            ),
            bounds=collection_bounds(artifact),
            feature_count=feature_count(artifact),
            fields=fields,
        ),
        style=style,
    )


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
        self._queries = FeatureQueries(uow, storage, availability)
        self._availability = availability
        self._tiler = tiler
        self._tiler_config = tiler_config
        self._mask_cache = (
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
            if artifact.artifact_type == GEO_FEATURE_COLLECTION_ARTIFACT_TYPE:
                name = artifact.metadata.get("source_name")
                feature_layer = _feature_render_layer(
                    artifact,
                    layer_id=str(artifact.id),
                    title=name if isinstance(name, str) and name else "Features",
                    visible=True,
                    opacity=1.0,
                    min_zoom=0,
                    max_zoom=22,
                    style=GeoVectorStyle.default(),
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
                    style=GeoRasterStyle.default(),
                )
                return GeoRenderResponse(
                    artifact_id=artifact.id,
                    kind="raster_scan",
                    basemap="openstreetmap",
                    initial_bounds=raster_layer.source.bounds,
                    layers=[raster_layer],
                )
            if artifact.artifact_type == GEO_MAP_LAYER_ARTIFACT_TYPE:
                resolved = await self._resolve_render_layer(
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
                document = GeoMapDocumentPayload.model_validate(artifact.inline_payload)
                layer_artifacts = await resolve_exact_artifacts(
                    self._availability,
                    document.layers,
                    expected_type=GEO_MAP_LAYER_ARTIFACT_TYPE,
                    context=f"Map document artifact {artifact.id}",
                    workspace_id=workspace_id,
                )
                document_layers: list[GeoRenderLayerResponse] = []
                layer_bounds: list[GeoBounds] = []
                for layer_artifact in layer_artifacts:
                    resolved = await self._resolve_render_layer(
                        layer_artifact,
                        workspace_id=workspace_id,
                    )
                    document_layers.append(resolved.layer)
                    if resolved.bounds is not None:
                        layer_bounds.append(resolved.bounds)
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

    async def _resolve_render_layer(
        self,
        layer_artifact: ArtifactObject,
        *,
        workspace_id: UUID,
    ) -> _ResolvedRenderLayer:
        if (
            layer_artifact.artifact_type != GEO_MAP_LAYER_ARTIFACT_TYPE
            or layer_artifact.schema_version != 1
        ):
            raise ArtifactContentUnavailableError(
                f"Artifact {layer_artifact.id} is not a geo.map_layer@1 artifact"
            )
        layer = GeoMapLayerPayload.model_validate(layer_artifact.inline_payload)
        if layer.source.kind == "feature_collection":
            source_artifact = (
                await resolve_exact_artifacts(
                    self._availability,
                    [layer.source.artifact],
                    expected_type=GEO_FEATURE_COLLECTION_ARTIFACT_TYPE,
                    context=f"Map layer artifact {layer_artifact.id}",
                    workspace_id=workspace_id,
                )
            )[0]
            if layer.style.kind == "raster":
                raise ValueError("Feature collection layer has non-vector style")
            rendered = _feature_render_layer(
                source_artifact,
                layer_id=str(layer_artifact.id),
                title=layer.title,
                visible=layer.visible,
                opacity=layer.opacity,
                min_zoom=layer.min_zoom,
                max_zoom=layer.max_zoom,
                style=layer.style,
            )
            return _ResolvedRenderLayer(rendered, rendered.source.bounds)
        if layer.source.kind == "raster_scan":
            source_artifact = (
                await resolve_exact_artifacts(
                    self._availability,
                    [layer.source.artifact],
                    expected_type=RASTER_SOURCE_TYPES,
                    context=f"Map layer artifact {layer_artifact.id}",
                    workspace_id=workspace_id,
                )
            )[0]
            if layer.style.kind != "raster":
                raise ValueError("Raster layer has non-raster style")
            tiler = require_raster_tiler(self._tiler, self._tiler_config)
            resolved = await load_geo_raster_info(
                source_artifact,
                workspace_id=workspace_id,
                uow=self._uow,
                tiler=tiler,
                mask_cache=self._mask_cache,
            )
            bounds = resolved.bounds
            return _ResolvedRenderLayer(
                GeoRenderLayerResponse(
                    id=str(layer_artifact.id),
                    title=layer.title,
                    visible=layer.visible,
                    opacity=layer.opacity,
                    min_zoom=layer.min_zoom,
                    max_zoom=layer.max_zoom,
                    source=GeoRasterRenderSourceResponse(
                        artifact_id=source_artifact.id,
                        tilejson_url=(
                            f"/v1/workspaces/{source_artifact.workspace_id}/artifacts/"
                            f"{source_artifact.id}/geo/raster/tilejson.json"
                        ),
                        bounds=bounds,
                    ),
                    style=layer.style,
                ),
                bounds,
            )
        if layer.source.kind == "raster_mosaic":
            if layer.style.kind != "raster":
                raise ValueError("Raster mosaic layer has non-raster style")
            tiler = require_raster_tiler(self._tiler, self._tiler_config)
            infos = await load_mosaic_infos(
                self._availability,
                layer.source.artifacts,
                tiler,
                context=f"Map layer artifact {layer_artifact.id}",
                workspace_id=workspace_id,
            )
            bounds = bounds_union([info.bounds for info in infos])
            assert bounds is not None  # a mosaic has at least one source
            return _ResolvedRenderLayer(
                GeoRenderLayerResponse(
                    id=str(layer_artifact.id),
                    title=layer.title,
                    visible=layer.visible,
                    opacity=layer.opacity,
                    min_zoom=layer.min_zoom,
                    max_zoom=layer.max_zoom,
                    source=GeoRasterRenderSourceResponse(
                        artifact_id=layer_artifact.id,
                        tilejson_url=(
                            f"/v1/workspaces/{layer_artifact.workspace_id}/artifacts/"
                            f"{layer_artifact.id}/geo/raster/tilejson.json"
                        ),
                        bounds=bounds,
                    ),
                    style=layer.style,
                ),
                bounds,
            )
        if layer.style.kind != "raster":
            raise ValueError("WMS layer has non-raster style")
        _ = validated_public_destination(layer.source.url, service_name="WMS")
        return _ResolvedRenderLayer(
            GeoRenderLayerResponse(
                id=str(layer_artifact.id),
                title=layer.title,
                visible=layer.visible,
                opacity=layer.opacity,
                min_zoom=layer.min_zoom,
                max_zoom=layer.max_zoom,
                source=GeoRasterRenderSourceResponse(
                    artifact_id=None,
                    tilejson_url=(
                        f"/v1/workspaces/{layer_artifact.workspace_id}/artifacts/"
                        f"{layer_artifact.id}/geo/raster/tilejson.json"
                    ),
                    bounds=layer.source.bounds,
                    attribution=layer.source.attribution,
                ),
                style=layer.style,
            ),
            layer.source.bounds,
        )
