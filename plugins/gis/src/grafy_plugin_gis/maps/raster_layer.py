"""Turn a georeferenced TIFF or virtual raster into a styled map layer."""

from typing import Annotated

from grafy_core.artifacts import NodeInput
from grafy_core.artifacts.documents import TiffFile
from grafy_core.nodes import Ref
from grafy_core.plugins import NodeCachePolicy
from grafy_core.raster.transforms import VirtualRaster
from grafy_core.spatial.contracts import (
    GeoMapLayer,
    GeoRasterArtifactSource,
    GeoRasterStyle,
)
from pydantic import Field, StrictStr

from grafy_plugin_gis.declaration import GIS
from grafy_plugin_gis.maps.layer_config import MapLayerOutput, CommonLayerConfig


class RasterLayerConfig(CommonLayerConfig):
    title: StrictStr = Field(
        default="Raster layer", min_length=1, max_length=1_024, title="Title"
    )
    style: GeoRasterStyle = Field(default_factory=GeoRasterStyle, title="Style")


class RasterLayerInput(NodeInput):
    raster: Annotated[
        Ref[TiffFile] | Ref[VirtualRaster],
        Field(description="Georeferenced TIFF or virtual raster artifact reference."),
    ]


@GIS.function_node(
    operator_id="gis.map.raster_layer",
    version=1,
    title="Raster map layer",
    cache_policy=NodeCachePolicy.EXACT,
)
async def build_raster_layer(
    config: RasterLayerConfig,
    inputs: RasterLayerInput,
) -> MapLayerOutput:
    """Turn a georeferenced TIFF into a styled map layer."""

    return MapLayerOutput(
        layer=GeoMapLayer(
            title=config.title,
            visible=config.visible,
            opacity=config.opacity,
            min_zoom=config.min_zoom,
            max_zoom=config.max_zoom,
            source=GeoRasterArtifactSource(artifact=inputs.raster.plain()),
            style=config.style,
        )
    )
