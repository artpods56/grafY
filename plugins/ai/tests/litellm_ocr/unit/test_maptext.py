import json
from base64 import b64encode

import httpx
import pytest
from grafy_core.nodes import UserFacingNodeError
from grafy_core.providers.clients import serve_client
from grafy_plugin_ai.litellm_ocr.maptext import (
    MAPTEXT_MODEL,
    MAPTEXT_URL,
    MapTextConfig,
    MapTextDetector,
)
from pydantic import SecretStr


def _detector(config: MapTextConfig) -> MapTextDetector:
    return MapTextDetector(SecretStr("maptext-test-key"), config)


def _answer(**changes: object) -> dict[str, object]:
    return {
        "width": 13,
        "height": 7,
        "model": MAPTEXT_MODEL,
        "polygons": [[[0, 0], [4, 1], [13, 0], [13, 5], [4, 7], [0, 6]]],
        "scores": [0.83],
    } | changes


async def test_maptext_keeps_curved_boundaries_and_confidence() -> None:
    def respond(request: httpx.Request) -> httpx.Response:
        assert str(request.url) == MAPTEXT_URL
        assert request.headers["Authorization"] == "Bearer maptext-test-key"
        assert json.loads(request.content) == {
            "image_base64": b64encode(b"tile").decode("ascii"),
            "resolution": 1536,
            "confidence": 0.4,
            "autocontrast": True,
        }
        return httpx.Response(200, json=_answer())

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        with serve_client(client):
            regions = await _detector(MapTextConfig()).detect(
                b"tile", width=13, height=7
            )
    assert len(regions) == 1
    assert regions[0].polygon == [(0, 0), (4, 1), (13, 0), (13, 5), (4, 7), (0, 6)]
    assert regions[0].score == 0.83
    assert regions[0].text is None


@pytest.mark.parametrize(
    "change",
    [
        {"model": "other"},
        {"height": 8},
        {"polygons": [[[0, 0], [14, 0], [1, 1]]]},
        {"polygons": [[[1, 0], [3, 0]]]},
        {"scores": []},
        {"scores": [1.01]},
    ],
)
async def test_maptext_rejects_bad_response(change: dict[str, object]) -> None:
    def respond(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=_answer(**change))

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        with serve_client(client), pytest.raises(UserFacingNodeError, match="MapText"):
            await _detector(MapTextConfig()).detect(b"tile", width=13, height=7)


async def test_maptext_rejects_huge_tiles_before_dispatch() -> None:
    with pytest.raises(UserFacingNodeError, match="Automatic"):
        await _detector(MapTextConfig()).detect(b"tile", width=3000, height=3000)


def test_maptext_cache_identity_tracks_only_inference_settings() -> None:
    identity = _detector(MapTextConfig()).cache_identity()
    assert "maptext-test-key" not in repr(identity)
    assert (
        identity
        == _detector(MapTextConfig(max_retries=0, timeout_ms=1000)).cache_identity()
    )
    for config in (
        MapTextConfig(confidence=0.8),
        MapTextConfig(resolution=1024),
        MapTextConfig(autocontrast=False),
    ):
        assert _detector(config).cache_identity() != identity
