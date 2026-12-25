"""Turn a feature collection into a styled vector map layer."""

from typing import Annotated

from grafy_core.artifacts import NodeInput
from grafy_core.nodes import Ref
from grafy_core.nodes.config_ui import field_ui
from grafy_core.plugins import NodeCachePolicy
from grafy_core.spatial.contracts import (
    GeoFeatureArtifactSource,
    GeoFeatureCollection,
    GeoFeatureStyle,
    GeoMapLayer,
    GeoVectorStyle,
)
from pydantic import Field, StrictStr

from grafy_plugin_gis.declaration import GIS
from grafy_plugin_gis.maps.layer_config import MapLayerOutput, CommonLayerConfig


class VectorLayerConfig(CommonLayerConfig):
    title: StrictStr = Field(
        default="Vector layer", min_length=1, max_length=1_024, title="Title"
    )
    style: GeoFeatureStyle = Field(
        default_factory=GeoVectorStyle,
        title="Style",
        json_schema_extra=field_ui(
            widget="segmented",
            enum_labels={"vector": "Uniform", "categorized_points": "Categories"},
        ),
    )


class VectorLayerInput(NodeInput):
    features: Annotated[
        Ref[GeoFeatureCollection],
        Field(description="Exact feature collection artifact reference."),
    ]


@GIS.function_node(
    operator_id="gis.map.vector_layer",
    version=1,
    title="Vector map layer",
    cache_policy=NodeCachePolicy.EXACT,
)
async def build_vector_layer(
    config: VectorLayerConfig,
    inputs: VectorLayerInput,
) -> MapLayerOutput:
    """Turn a feature collection into a styled vector map layer."""

    return MapLayerOutput(
        layer=GeoMapLayer(
            title=config.title,
            visible=config.visible,
            opacity=config.opacity,
            min_zoom=config.min_zoom,
            max_zoom=config.max_zoom,
            source=GeoFeatureArtifactSource(artifact=inputs.features.plain()),
            style=config.style,
        )
    )
