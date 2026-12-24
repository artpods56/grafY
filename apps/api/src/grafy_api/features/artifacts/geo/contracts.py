from typing import Annotated, Literal
from uuid import UUID

from grafy_core.artifacts import JsonObject
from grafy_core.spatial.contracts import (
    BasemapKind,
    GeoBounds,
    GeoFeatureCollectionMetadata,
    GeoPropertyValueType,
)
from grafy_core.spatial.contracts import (
    GeoRasterStyle as StoredGeoRasterStyle,
)
from grafy_core.spatial.contracts import (
    GeoVectorStyle as StoredGeoVectorStyle,
)
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    StrictFloat,
    StrictInt,
    StrictStr,
)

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


class GeoFillStyle(ApiResponse):
    model_config = ConfigDict(extra="forbid")

    enabled: bool
    color: str = Field(pattern=r"^#[0-9a-fA-F]{6}$")
    opacity: float = Field(ge=0.0, le=1.0)


class GeoLineStyle(ApiResponse):
    model_config = ConfigDict(extra="forbid")

    enabled: bool
    color: str = Field(pattern=r"^#[0-9a-fA-F]{6}$")
    opacity: float = Field(ge=0.0, le=1.0)
    width: float = Field(ge=0.0, le=64.0)


class GeoPointStyle(ApiResponse):
    model_config = ConfigDict(extra="forbid")

    enabled: bool
    color: str = Field(pattern=r"^#[0-9a-fA-F]{6}$")
    opacity: float = Field(ge=0.0, le=1.0)
    radius: float = Field(ge=0.0, le=128.0)
    stroke_color: str = Field(pattern=r"^#[0-9a-fA-F]{6}$")
    stroke_width: float = Field(ge=0.0, le=32.0)


type GeoCategoryValue = StrictStr | StrictInt | StrictFloat | StrictBool


class GeoPointCategory(ApiResponse):
    model_config = ConfigDict(extra="forbid")

    id: StrictStr = Field(
        min_length=1,
        max_length=64,
        pattern=r"^[A-Za-z][A-Za-z0-9_-]*$",
    )
    title: StrictStr = Field(min_length=1, max_length=1_024)
    values: list[GeoCategoryValue] = Field(min_length=1, max_length=128)
    point: GeoPointStyle
    min_zoom: StrictInt = Field(ge=0, le=24)
    max_zoom: StrictInt = Field(ge=0, le=24)


class GeoLabelStyle(ApiResponse):
    model_config = ConfigDict(extra="forbid")

    property: str = Field(min_length=1, max_length=1_024)
    color: str = Field(pattern=r"^#[0-9a-fA-F]{6}$")
    size: float = Field(ge=6.0, le=72.0)
    halo_color: str = Field(pattern=r"^#[0-9a-fA-F]{6}$")
    halo_width: float = Field(ge=0.0, le=16.0)


class GeoVectorStyle(ApiResponse):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["vector"]
    fill: GeoFillStyle
    line: GeoLineStyle
    outline: GeoLineStyle
    point: GeoPointStyle
    label: GeoLabelStyle | None

    @classmethod
    def default(cls) -> "GeoVectorStyle":
        return cls.model_validate(StoredGeoVectorStyle())


class GeoCategorizedPointStyle(ApiResponse):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["categorized_points"]
    category_property: StrictStr = Field(min_length=1, max_length=1_024)
    categories: list[GeoPointCategory] = Field(min_length=1, max_length=128)
    label: GeoLabelStyle | None


class GeoRasterStyle(ApiResponse):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["raster"]
    opacity: float = Field(ge=0.0, le=1.0)
    brightness_min: float = Field(ge=0.0, le=1.0)
    brightness_max: float = Field(ge=0.0, le=1.0)
    contrast: float = Field(ge=-1.0, le=1.0)
    saturation: float = Field(ge=-1.0, le=1.0)
    hue: float = Field(ge=0.0, le=359.0)
    resampling: Literal["linear", "nearest"]

    @classmethod
    def default(cls) -> "GeoRasterStyle":
        return cls.model_validate(StoredGeoRasterStyle())


GeoLayerStyle = Annotated[
    GeoVectorStyle | GeoCategorizedPointStyle | GeoRasterStyle,
    Field(discriminator="kind"),
]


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
