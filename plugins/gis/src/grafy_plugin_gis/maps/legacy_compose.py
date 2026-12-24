"""Unlisted v1 composition for saved graphs that feed one map-layer sequence."""

from typing import Annotated, Self

from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.nodes import RefSequence
from grafy_core.plugins import NodeCachePolicy
from grafy_core.spatial.bounds import Bounds, validated_bounds
from grafy_core.spatial.contracts import BasemapKind, GeoMapDocument, GeoMapLayer
from pydantic import Field, field_validator, model_validator

from grafy_plugin_gis.declaration import GIS


class ComposeMapConfig(NodeConfig):
    basemap: BasemapKind = "openstreetmap"
    initial_bounds: Bounds | None = None

    @field_validator("initial_bounds")
    @classmethod
    def validate_initial_bounds(cls, value: Bounds | None) -> Bounds | None:
        return validated_bounds(value, field_name="initial_bounds")


class ComposeMapInput(NodeInput):
    layers: Annotated[
        RefSequence[GeoMapLayer],
        Field(description="Ordered map-layer artifact reference sequence."),
    ]

    @model_validator(mode="after")
    def validate_ordered_layers(self) -> Self:
        if not self.layers.ordered:
            raise ValueError("Map composition requires an ordered map-layer sequence")
        return self


class ComposeMapOutput(NodeOutput):
    map: Annotated[
        GeoMapDocument,
        Field(description="Ordered interactive map composition."),
    ]


@GIS.function_node(
    operator_id="gis.map.compose",
    version=1,
    listed=False,
    title="Compose map",
    cache_policy=NodeCachePolicy.EXACT,
)
async def compose_map(
    config: ComposeMapConfig,
    inputs: ComposeMapInput,
) -> ComposeMapOutput:
    """Compose an ordered sequence of map layers into an interactive map."""

    return ComposeMapOutput(
        map=GeoMapDocument(
            layers=inputs.layers.item_refs,
            basemap=config.basemap,
            initial_bounds=config.initial_bounds,
        )
    )
