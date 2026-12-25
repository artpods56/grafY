from typing import Annotated, Literal
from uuid import UUID

from grafy_core.artifacts import JsonObject
from grafy_core.spatial.contracts import (
    BasemapKind,
    GeoBounds,
    GeoFeatureCollectionMetadata,
    GeoPropertyValueType,
)
from grafy_core.spatial.styles import GeoLayerStyle
from pydantic import BaseModel, ConfigDict, Field

from grafy_api.features.artifacts.contracts import ArtifactExactMatchRow
from grafy_api.shared.http_models import ApiResponse

type GeoArtifactKind = Literal[
    "feature_collection",
    "raster_scan",
    "map_layer",
    "map_document",
]


class GeoPropertyFieldResponse(ApiResponse):
    id: str = Field(min_length=1, max_length=255)
    title: str = Field(min_length=1, max_length=1_024)
    value_type: GeoPropertyValueType


class GeoFeatureManifestMetadata(GeoFeatureCollectionMetadata):
    property_fields: list[GeoPropertyFieldResponse] = Field(
        default_factory=list,
    )


class GeoRasterRenderSourceResponse(ApiResponse):
    kind: Literal["raster"] = "raster"
    artifact_id: UUID | None
    tilejson_url: str
    bounds: GeoBounds
    attribution: str | None = None


class GeoJsonRenderSourceResponse(ApiResponse):
    """A stored feature collection the browser fetches whole and draws itself."""

    kind: Literal["geojson"] = "geojson"
    artifact_id: UUID
    data_url: str
    bounds: GeoBounds | None
    feature_count: int = Field(ge=0)
    fields: list[GeoPropertyFieldResponse] = Field(default_factory=list)


GeoRenderSourceResponse = Annotated[
    GeoJsonRenderSourceResponse | GeoRasterRenderSourceResponse,
    Field(discriminator="kind"),
]


class GeoRenderLayerResponse(ApiResponse):
    id: str
    title: str
    visible: bool
    opacity: float = Field(ge=0.0, le=1.0)
    min_zoom: int = Field(ge=0, le=24)
    max_zoom: int = Field(ge=0, le=24)
    source: GeoRenderSourceResponse
    style: GeoLayerStyle


class GeoRenderRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    artifact_ids: list[UUID] = Field(min_length=1, max_length=64)
    basemap: BasemapKind = "openstreetmap"


class GeoRenderResponse(ApiResponse):
    artifact_id: UUID
    kind: GeoArtifactKind
    basemap: Literal["openstreetmap", "none"]
    initial_bounds: GeoBounds | None
    layers: list[GeoRenderLayerResponse]


class GpkgLayerSummary(ApiResponse):
    name: str
    title: str
    geometry_type: str
    feature_count: int | None
    """``None`` when the layer could not be counted, or not in time."""
    crs: str | None
    """For example ``EPSG:2180``; ``None`` when the layer has none."""
    readable: bool
    """``False`` when ``gis.gpkg.read`` would refuse the layer."""


class GpkgLayersResponse(ApiResponse):
    layers: list[GpkgLayerSummary]


class GeoExactFeatureResponse(ApiResponse):
    source_artifact_id: UUID
    feature_index: int = Field(ge=0)
    feature: JsonObject


class GeoFeatureQueryRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    rows: list[ArtifactExactMatchRow] = Field(min_length=1, max_length=50)


class GeoFeatureQueryResponse(ApiResponse):
    artifact_id: UUID
    bounds: GeoBounds | None
    matched_feature_count: int = Field(ge=0)
    source_artifact_ids: list[UUID]


class GeoRasterTileJsonResponse(ApiResponse):
    tilejson: Literal["3.0.0"] = "3.0.0"
    name: str
    tiles: list[str] = Field(min_length=1)
    bounds: GeoBounds
    minzoom: int = Field(ge=0, le=24)
    maxzoom: int = Field(ge=0, le=24)
    attribution: str | None = None
    scheme: Literal["xyz"] = "xyz"
