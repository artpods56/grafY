"""Describe a bounded remote WMS source as a raster map layer."""

from grafy_core.artifacts import NodeInput
from grafy_core.plugins import NodeCachePolicy
from grafy_core.providers.egress import validated_public_destination
from grafy_core.spatial.bounds import Bounds
from grafy_core.spatial.contracts import (
    GeoMapLayer,
    GeoRasterStyle,
    GeoWmsSource,
    WmsImageFormat,
    WmsVersion,
)
from pydantic import AnyHttpUrl, Field, StrictStr, field_validator

from grafy_plugin_gis.declaration import GIS
from grafy_plugin_gis.maps.layer_config import MapLayerOutput, CommonLayerConfig


class WmsLayerConfig(CommonLayerConfig):
    url: AnyHttpUrl
    layer: StrictStr = Field(min_length=1, max_length=1_024)
    version: WmsVersion = "1.3.0"
    format: WmsImageFormat = "image/png"
    bounds: Bounds
    attribution: StrictStr = Field(min_length=1, max_length=4_096)
    style_name: StrictStr | None = Field(default=None, max_length=1_024)
    style: GeoRasterStyle = Field(default_factory=GeoRasterStyle)

    @field_validator("url")
    @classmethod
    def validate_service_url(cls, value: AnyHttpUrl) -> AnyHttpUrl:
        return validated_public_destination(value, service_name="WMS")


@GIS.function_node(
    operator_id="gis.map.wms_layer",
    version=1,
    title="Remote WMS map layer",
    cache_policy=NodeCachePolicy.EXACT,
)
async def build_wms_layer(
    config: WmsLayerConfig,
    _inputs: NodeInput,
) -> MapLayerOutput:
    """Describe a bounded remote WMS source as a raster map layer."""

    return MapLayerOutput(
        layer=GeoMapLayer(
            title=config.title,
            visible=config.visible,
            opacity=config.opacity,
            min_zoom=config.min_zoom,
            max_zoom=config.max_zoom,
            source=GeoWmsSource(
                url=config.url,
                layer=config.layer,
                version=config.version,
                format=config.format,
                bounds=config.bounds,
                attribution=config.attribution,
                style_name=config.style_name,
            ),
            style=config.style,
        )
    )
