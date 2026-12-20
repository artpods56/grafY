"""Resolve map layer artifacts into render descriptors and footprints."""

from dataclasses import dataclass
from typing import cast
from uuid import UUID

from grafy_core.artifacts import ArtifactObject
from grafy_core.providers.egress import validated_public_destination
from grafy_core.ports.artifacts import UnitOfWorkPort
from grafy_core.spatial.contracts import GeoBounds
from grafy_shared.config.tiler import TilerConfig

from grafy_api.features.artifacts.availability import ArtifactAvailability
from grafy_api.features.artifacts.geo.contracts import (
    GeoCategorizedPointStyle,
    GeoJsonRenderSourceResponse,
    GeoMapLayerPayload,
    GeoPropertyFieldResponse,
    GeoRasterRenderSourceResponse,
    GeoRenderLayerResponse,
    GeoVectorStyle,
)
from grafy_api.features.artifacts.geo.raster_masks import RasterMaskCache
from grafy_api.features.artifacts.geo.sources import (
    GEO_FEATURE_COLLECTION_ARTIFACT_TYPE,
    GEO_MAP_LAYER_ARTIFACT_TYPE,
    RASTER_SOURCE_TYPES,
    bounds_union,
    collection_bounds,
    feature_count,
    load_geo_raster_info,
    load_mosaic_infos,
    resolve_exact_artifacts,
)
from grafy_api.features.artifacts.geo.tiff import require_raster_tiler
from grafy_api.ports.tiler import TilerPort
from grafy_api.shared.failures import ArtifactContentUnavailableError


@dataclass(frozen=True, slots=True)
class ResolvedRenderLayer:
    """One map layer's rendered layer and footprint."""

    layer: GeoRenderLayerResponse
    bounds: GeoBounds | None


def feature_render_layer(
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


class RenderLayerResolver:
    """Resolve the source and style of one stored map layer."""

    def __init__(
        self,
        uow: UnitOfWorkPort,
        *,
        availability: ArtifactAvailability,
        tiler: TilerPort | None = None,
        tiler_config: TilerConfig | None = None,
        mask_cache: RasterMaskCache | None = None,
    ) -> None:
        self._uow = uow
        self._availability = availability
        self._tiler = tiler
        self._tiler_config = tiler_config
        self._mask_cache = mask_cache

    async def resolve(
        self,
        layer_artifact: ArtifactObject,
        *,
        workspace_id: UUID,
    ) -> ResolvedRenderLayer:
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
            rendered = feature_render_layer(
                source_artifact,
                layer_id=str(layer_artifact.id),
                title=layer.title,
                visible=layer.visible,
                opacity=layer.opacity,
                min_zoom=layer.min_zoom,
                max_zoom=layer.max_zoom,
                style=layer.style,
            )
            return ResolvedRenderLayer(rendered, rendered.source.bounds)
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
            return ResolvedRenderLayer(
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
            return ResolvedRenderLayer(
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
        return ResolvedRenderLayer(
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
