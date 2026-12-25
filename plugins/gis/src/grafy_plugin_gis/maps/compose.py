"""Compose layers, features and rasters into one interactive map."""

from typing import Annotated
from uuid import UUID

from grafy_core.artifacts import (
    ArtifactRef,
    ArtifactRefSequence,
    NodeConfig,
    NodeInput,
    NodeOutput,
)
from grafy_core.artifacts.documents import TiffFile
from grafy_core.nodes import Plugs, Ref, RefSequence, UserFacingNodeError
from grafy_core.plugins import NodeCachePolicy
from grafy_core.raster.transforms import VirtualRaster
from grafy_core.spatial.bounds import Bounds, validated_bounds
from grafy_core.spatial.contracts import (
    BasemapKind,
    GeoFeatureCollection,
    GeoMapDocument,
    GeoMapLayer,
)
from pydantic import Field, field_validator

from grafy_plugin_gis.declaration import GIS


class ComposeMapConfig(NodeConfig):
    basemap: BasemapKind = Field(default="openstreetmap", title="Basemap")
    initial_bounds: Bounds | None = Field(
        default=None,
        title="Initial bounds",
        description="Map view when the map opens, as west, south, east, north.",
    )

    @field_validator("initial_bounds")
    @classmethod
    def validate_initial_bounds(cls, value: Bounds | None) -> Bounds | None:
        return validated_bounds(value, field_name="initial_bounds")


class ComposeMapInput(NodeInput):
    layers: Annotated[
        list[
            Ref[GeoMapLayer]
            | RefSequence[GeoMapLayer]
            | Ref[GeoFeatureCollection]
            | RefSequence[GeoFeatureCollection]
            | Ref[TiffFile]
            | RefSequence[TiffFile]
            | Ref[VirtualRaster]
            | RefSequence[VirtualRaster]
        ],
        Plugs(variadic=True, instance=True, spare=True),
    ] = Field(
        min_length=1,
        title="Layers",
        description=(
            "Map layers, features, georeferenced TIFFs or virtual rasters, or "
            "lists of them, drawn bottom to top. Anything but a map layer is "
            "drawn with the default style."
        ),
    )


class ComposeMapOutput(NodeOutput):
    map: Annotated[
        GeoMapDocument,
        Field(description="Ordered interactive map composition."),
    ]


@GIS.function_node(
    operator_id="gis.map.compose",
    version=2,
    title="Compose map",
    cache_policy=NodeCachePolicy.EXACT,
)
async def compose_map(
    config: ComposeMapConfig,
    inputs: ComposeMapInput,
) -> ComposeMapOutput:
    """Compose layers, features and rasters into one interactive map."""

    refs: list[ArtifactRef] = []
    seen: set[UUID] = set()
    for entry in inputs.layers:
        if isinstance(entry, ArtifactRefSequence):
            if not entry.ordered:
                raise UserFacingNodeError("Map composition requires ordered lists.")
            items = entry.item_refs
        else:
            items = [entry]
        for item in items:
            if item.artifact_id in seen:
                raise UserFacingNodeError(
                    f"Map layer artifact {item.artifact_id} is connected more than "
                    "once."
                )
            seen.add(item.artifact_id)
            refs.append(item.plain())
    if not refs:
        raise UserFacingNodeError("Map composition requires at least one layer.")
    return ComposeMapOutput(
        map=GeoMapDocument(
            layers=refs,
            basemap=config.basemap,
            initial_bounds=config.initial_bounds,
        )
    )
