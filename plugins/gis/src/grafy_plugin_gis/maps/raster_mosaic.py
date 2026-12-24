"""Compose georeferenced rasters into one on-the-fly mosaic map layer."""

from typing import Annotated

from grafy_core.artifacts import ArtifactRef, ArtifactRefSequence, NodeInput
from grafy_core.artifacts.documents import TiffFile
from grafy_core.nodes import Plugs, Ref, RefSequence, UserFacingNodeError
from grafy_core.plugins import NodeCachePolicy
from grafy_core.raster.transforms import VirtualRaster
from grafy_core.spatial.contracts import (
    MAX_RASTER_MOSAIC_SOURCES,
    GeoMapLayer,
    GeoRasterMosaicSource,
    GeoRasterStyle,
)
from pydantic import Field, StrictStr

from grafy_plugin_gis.declaration import GIS
from grafy_plugin_gis.maps.layer_config import MapLayerOutput, CommonLayerConfig


class RasterMosaicConfig(CommonLayerConfig):
    title: StrictStr = Field(default="Raster mosaic", min_length=1, max_length=1_024)
    style: GeoRasterStyle = Field(default_factory=GeoRasterStyle)


class RasterMosaicInput(NodeInput):
    rasters: Annotated[
        list[
            Ref[TiffFile]
            | RefSequence[TiffFile]
            | Ref[VirtualRaster]
            | RefSequence[VirtualRaster]
        ],
        Plugs(variadic=True, instance=True),
        Field(
            min_length=1,
            title="Rasters",
            description=(
                "Georeferenced TIFF files or virtual rasters, or lists of them, "
                "stacked bottom to top on the fly. Masked-out areas are "
                "transparent, so lower rasters show through them; the mask's "
                "fill color is not drawn. Opaque pixels cover lower rasters."
            ),
        ),
    ]


@GIS.function_node(
    operator_id="gis.map.raster_mosaic",
    version=1,
    title="Raster mosaic layer",
    cache_policy=NodeCachePolicy.EXACT,
)
async def build_raster_mosaic(
    config: RasterMosaicConfig,
    inputs: RasterMosaicInput,
) -> MapLayerOutput:
    """Compose georeferenced rasters into one on-the-fly mosaic map layer."""

    refs: list[ArtifactRef] = []
    seen: set[object] = set()
    for entry in inputs.rasters:
        items = entry.item_refs if isinstance(entry, ArtifactRefSequence) else [entry]
        for item in items:
            if item.artifact_id in seen:
                raise UserFacingNodeError(
                    f"Raster artifact {item.artifact_id} is connected more than once."
                )
            seen.add(item.artifact_id)
            refs.append(item.plain())
    if not refs:
        raise UserFacingNodeError(
            "Raster mosaic requires at least one georeferenced raster."
        )
    if len(refs) > MAX_RASTER_MOSAIC_SOURCES:
        raise UserFacingNodeError(
            f"Raster mosaic supports at most {MAX_RASTER_MOSAIC_SOURCES} rasters, "
            f"got {len(refs)}."
        )
    return MapLayerOutput(
        layer=GeoMapLayer(
            title=config.title,
            visible=config.visible,
            opacity=config.opacity,
            min_zoom=config.min_zoom,
            max_zoom=config.max_zoom,
            source=GeoRasterMosaicSource(artifacts=refs),
            style=config.style,
        )
    )
