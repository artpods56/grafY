import json
from base64 import b64decode, b64encode
from io import BytesIO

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
from PIL import Image, ImageChops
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


async def test_maptext_accepts_dense_tiles_with_over_300_polygons() -> None:
    count = 350
    polygons = [[[0.0, 0.0], [4.0, 0.0], [4.0, 3.0], [0.0, 3.0]] for _ in range(count)]
    scores = [0.75] * count

    def respond(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=_answer(polygons=polygons, scores=scores))

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        with serve_client(client):
            regions = await _detector(MapTextConfig()).detect(
                b"tile", width=13, height=7
            )
    assert len(regions) == count


async def test_maptext_rejects_nan_or_infinity_scores() -> None:
    raw = (
        '{"width": 13, "height": 7, "model": "'
        + MAPTEXT_MODEL
        + '", "polygons": [[[0, 0], [4, 0], [4, 3]]], "scores": [NaN]}'
    )

    def respond(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=raw.encode("utf-8"))

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        with serve_client(client), pytest.raises(UserFacingNodeError, match="MapText"):
            await _detector(MapTextConfig()).detect(b"tile", width=13, height=7)


async def test_maptext_repairs_self_intersecting_polygon_and_skips_zero_area() -> None:
    bowtie = [[0.0, 0.0], [10.0, 6.0], [10.0, 0.0], [0.0, 6.0]]
    collinear = [[0.0, 0.0], [4.0, 0.0], [8.0, 0.0]]

    def respond(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200, json=_answer(polygons=[bowtie, collinear], scores=[0.9, 0.5])
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        with serve_client(client):
            regions = await _detector(MapTextConfig()).detect(
                b"tile", width=13, height=7
            )
    assert len(regions) == 1
    assert regions[0].score == 0.9
    from shapely import Polygon

    assert Polygon(regions[0].polygon).is_valid
    assert Polygon(regions[0].polygon).area > 0.0


async def test_maptext_recovers_paired_axis_only_for_ordered_rails() -> None:
    rail = [[i / 2, 1.0] for i in range(25)]
    bottom = [[i / 2, 5.0] for i in reversed(range(25))]
    bad = rail.copy()
    bad[7] = [1.0, 2.0]
    polygons = [rail + bottom, bad + bottom]

    def respond(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=_answer(polygons=polygons, scores=[0.9, 0.8]))

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        with serve_client(client):
            clean, backtracking = await _detector(MapTextConfig()).detect(
                b"tile", width=13, height=7
            )
    assert clean.centerline == [(i / 2, 3.0) for i in range(25)]
    assert backtracking.centerline is None


@pytest.mark.parametrize("color", [(80, 80, 80, 220), (20, 110, 190, 255)])
async def test_maptext_compacts_large_png_without_changing_visible_pixels(
    color: tuple[int, int, int, int],
) -> None:
    image = Image.new("RGBA", (1100, 1000), color)
    buf = BytesIO()
    image.save(buf, format="PNG", compress_level=0)
    assert len(buf.getvalue()) > 4 * 1024**2
    expected = Image.alpha_composite(
        Image.new("RGBA", image.size, "white"), image
    ).convert("RGB")

    def respond(request: httpx.Request) -> httpx.Response:
        png = b64decode(json.loads(request.content)["image_base64"])
        assert len(png) <= 4 * 1024**2
        with Image.open(BytesIO(png)) as opened:
            assert opened.mode == ("L" if color[0] == color[1] else "RGB")
            assert (
                ImageChops.difference(opened.convert("RGB"), expected).getbbox() is None
            )
        return httpx.Response(200, json=_answer(width=1100, height=1000))

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        with serve_client(client):
            await _detector(MapTextConfig()).detect(
                buf.getvalue(), width=1100, height=1000
            )
