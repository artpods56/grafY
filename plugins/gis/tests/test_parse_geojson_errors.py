from uuid import UUID

import pytest
from grafy_core.artifacts import NodeConfig
from grafy_core.artifacts.documents import GeoJsonFile
from grafy_core.nodes import MAX_NODE_ERROR_MESSAGE_LENGTH, NodeExecutionContext
from grafy_plugin_gis.features.parse_geojson import (
    GeoJsonParseError,
    GeoJsonParseInput,
    ParseGeoJsonNode,
)


@pytest.mark.parametrize(
    "content, message",
    [
        (
            b'{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Point","coordinates":[500000,600000]}}]}',
            "coordinates are outside WGS84",
        ),
        (
            b'{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Point","coordinates":[]}}]}',
            "valid GeoJSON FeatureCollection",
        ),
        (b"broken", "valid GeoJSON FeatureCollection"),
    ],
)
async def test_geojson_range_error_is_distinct_from_malformed_input(
    content: bytes, message: str
) -> None:
    context = NodeExecutionContext(workspace_id=UUID(int=1))
    inputs = GeoJsonParseInput(
        file=GeoJsonFile.from_content(
            content, content_type=GeoJsonFile.media_type, filename="private.geojson"
        )
    )

    with pytest.raises(GeoJsonParseError, match=message) as raised:
        await ParseGeoJsonNode().run(context, NodeConfig(), inputs)

    assert len(str(raised.value)) <= MAX_NODE_ERROR_MESSAGE_LENGTH
    assert "private.geojson" not in str(raised.value)
    assert isinstance(raised.value.__cause__, ValueError)
