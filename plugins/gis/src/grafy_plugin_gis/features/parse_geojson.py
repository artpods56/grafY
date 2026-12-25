"""Parse a persisted GeoJSON document into an exact WGS84 collection."""

import asyncio
from typing import Annotated, final, override

from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.artifacts.documents import GeoJsonFile, JsonFile
from grafy_core.nodes import Node, NodeExecutionContext, UserFacingNodeError
from grafy_core.plugins import NodeCachePolicy
from grafy_core.spatial.contracts import GeoFeatureCollection
from pydantic import Field

from grafy_plugin_gis.declaration import GIS

_HANDLE_READ_LIMIT = 256 * 1024 * 1024


class GeoJsonParseError(UserFacingNodeError):
    """A GeoJSON document could not be parsed into a feature collection."""


class GeoJsonParseInput(NodeInput):
    file: Annotated[
        GeoJsonFile | JsonFile,
        Field(description="GeoJSON document to parse."),
    ]


class GeoJsonParseOutput(NodeOutput):
    features: Annotated[
        GeoFeatureCollection,
        Field(description="Features in WGS84 longitude and latitude."),
    ]


@GIS.node(
    operator_id="gis.geojson.parse",
    version=1,
    title="Parse GeoJSON",
    cache_policy=NodeCachePolicy.EXACT,
)
@final
class ParseGeoJsonNode(Node[NodeConfig, GeoJsonParseInput, GeoJsonParseOutput]):
    """Parse one persisted GeoJSON document into an exact WGS84 collection."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        _config: NodeConfig,
        inputs: GeoJsonParseInput,
        /,
    ) -> GeoJsonParseOutput:
        del context
        content = await inputs.file.read(max_bytes=_HANDLE_READ_LIMIT)
        source_name = inputs.file.filename or "this file"
        try:
            features = await asyncio.to_thread(
                GeoFeatureCollection.from_geojson_bytes,
                content,
                source_name,
            )
        except ValueError as exc:
            # Core reports range violations as plain ValueErrors with a feature index.
            if str(exc).endswith(
                "coordinates are outside WGS84 longitude/latitude ranges"
            ):
                raise GeoJsonParseError(
                    "GeoJSON coordinates are outside WGS84. Use longitude between "
                    "-180 and 180 and latitude between -90 and 90 degrees."
                ) from exc
            raise GeoJsonParseError(
                "The file does not contain a valid GeoJSON FeatureCollection"
            ) from exc
        return GeoJsonParseOutput(features=features)
