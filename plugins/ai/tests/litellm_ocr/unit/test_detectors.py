"""CRAFT and YOLO detector request and response contracts."""

import json
from base64 import b64decode, b64encode
from collections.abc import Sequence
from io import BytesIO
from typing import Protocol, cast

import httpx
import pytest
from grafy_core.nodes import UserFacingNodeError
from grafy_core.providers.clients import serve_client
from grafy_plugin_ai.litellm_ocr.craft import CRAFT_MODEL
from PIL import Image
from pydantic import SecretStr


class _ApproxFactory(Protocol):
    def __call__(
        self,
        expected: Sequence[float],
        rel: float | None = None,
        abs: float | None = None,
        nan_ok: bool = False,
    ) -> object: ...


_approx = cast(_ApproxFactory, pytest.approx)


def _png() -> bytes:
    image = Image.new("RGB", (2, 2), color=(1, 2, 3))
    buffer = BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


async def test_craft_detector_sends_configured_thresholds_with_each_window() -> None:
    from grafy_plugin_ai.litellm_ocr.craft import CraftConfig, CraftDetector

    captured: dict[str, object] = {}

    def craft(request: httpx.Request) -> httpx.Response:
        captured.update(json.loads(request.content))
        return httpx.Response(
            200,
            json={"width": 2, "height": 2, "model": CRAFT_MODEL, "polygons": []},
        )

    client = httpx.AsyncClient(transport=httpx.MockTransport(craft))
    with serve_client(client):
        detector = CraftDetector(
            SecretStr("scoped-test-key"),
            timeout_ms=5_000,
            max_retries=0,
            text_threshold=0.85,
            link_threshold=0.5,
            low_text=0.45,
        )
        regions = await detector.detect(_png(), width=2, height=2)

    assert regions == []
    assert captured == {
        "image_base64": b64encode(_png()).decode("ascii"),
        "text_threshold": 0.85,
        "link_threshold": 0.5,
        "low_text": 0.45,
    }
    assert detector.request_options == {
        "text_threshold": 0.85,
        "link_threshold": 0.5,
        "low_text": 0.45,
    }
    defaults = CraftConfig()
    assert (defaults.text_threshold, defaults.link_threshold, defaults.low_text) == (
        0.7,
        0.4,
        0.4,
    )


def _yolo_answer(**overrides: object) -> dict[str, object]:
    from grafy_plugin_ai.litellm_ocr.yolo_text import YOLO_TEXT_MODEL

    return {
        "width": 2,
        "height": 2,
        "model": YOLO_TEXT_MODEL,
        "polygons": [[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]]],
        "scores": [0.42],
    } | overrides


async def test_yolo_text_detector_sends_its_options_and_keeps_scores() -> None:
    from grafy_plugin_ai.litellm_ocr.yolo_text import (
        YOLO_TEXT_URL,
        YoloTextConfig,
        YoloTextDetector,
    )

    captured: list[httpx.Request] = []

    def yolo(request: httpx.Request) -> httpx.Response:
        captured.append(request)
        return httpx.Response(200, json=_yolo_answer())

    client = httpx.AsyncClient(transport=httpx.MockTransport(yolo))
    with serve_client(client):
        detector = YoloTextDetector(
            SecretStr("scoped-test-key"),
            timeout_ms=5_000,
            max_retries=0,
            confidence=0.3,
            scale=0.75,
        )
        regions = await detector.detect(_png(), width=2, height=2)

    assert [(region.polygon, region.score) for region in regions] == [
        ([(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)], 0.42)
    ]
    assert [str(request.url) for request in captured] == [YOLO_TEXT_URL]
    assert json.loads(captured[0].content) == {
        "image_base64": b64encode(_png()).decode("ascii"),
        "confidence": 0.3,
        "scale": 0.75,
    }
    assert detector.cache_identity().options_payload() == {
        "confidence": 0.3,
        "scale": 0.75,
        "inference_passes": "upright",
    }
    defaults = YoloTextConfig()
    assert (defaults.confidence, defaults.scale, defaults.inference_passes) == (
        0.1,
        0.5,
        "upright",
    )
    assert (
        defaults.model_json_schema()["properties"]["inference_passes"]["x-grafy-widget"]
        == "segmented"
    )


@pytest.mark.parametrize(
    ("answer", "message"),
    [
        ({"scores": []}, "invalid text regions"),
        ({"width": 3}, "different image dimensions"),
        ({"model": "yolo26n-text"}, "unexpected model revision"),
    ],
)
async def test_yolo_text_detector_refuses_an_answer_it_cannot_trust(
    answer: dict[str, object], message: str
) -> None:
    from grafy_plugin_ai.litellm_ocr.yolo_text import YoloTextDetector

    client = httpx.AsyncClient(
        transport=httpx.MockTransport(
            lambda _request: httpx.Response(200, json=_yolo_answer(**answer))
        )
    )
    with serve_client(client):
        detector = YoloTextDetector(
            SecretStr("scoped-test-key"),
            timeout_ms=5_000,
            max_retries=0,
            confidence=0.1,
            scale=0.5,
        )
        with pytest.raises(UserFacingNodeError, match=message):
            await detector.detect(_png(), width=2, height=2)


def _window_png(width: int, height: int) -> bytes:
    image = Image.new("RGB", (width, height), color=(30, 40, 50))
    # Asymmetric L so 90° / 45° frames are not rotationally ambiguous.
    for y in range(8, min(height - 8, 56)):
        for x in range(8, min(width - 8, 20)):
            image.putpixel((x, y), (220, 40, 40))
    for y in range(max(8, height - 20), height - 8):
        for x in range(8, min(width - 8, 52)):
            image.putpixel((x, y), (40, 220, 40))
    buffer = BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def _quad(x0: float, y0: float, x1: float, y1: float) -> list[list[float]]:
    return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]


async def test_yolo_text_multipass_maps_boxes_dedups_and_keeps_unique() -> None:
    from grafy_plugin_ai.litellm_ocr.yolo_text import YOLO_TEXT_MODEL, YoloTextDetector
    from grafy_plugin_ai.litellm_ocr.yolo_text_geometry import (
        invert_rot45_points,
        invert_rot90_points,
        rot45_ccw_image,
        rot45_request_scale,
        rot90_ccw_image,
        rot90_points,
        transform_points,
    )

    # Large enough that the service MIN inference side does not force an illegal
    # 45° scale (production TIFF windows are ~1000 px).
    width, height = 320, 240
    png = _window_png(width, height)
    window = Image.open(BytesIO(png)).convert("RGB")
    rot90 = rot90_ccw_image(window)
    scale_45, canvas, _imgsz45 = rot45_request_scale(width, height, 0.5)
    rotated45, offset_x, offset_y = rot45_ccw_image(window, canvas)

    upright_unique = _quad(40, 50, 90, 70)
    upright_dup = _quad(120, 55, 180, 78)
    # Asymmetric tall box in the original frame; send its 90°-rotated corners.
    steep_local = [(20.0, 30.0), (40.0, 30.0), (40.0, 200.0), (20.0, 200.0)]
    steep_rot = rot90_points(steep_local, 1, height, width)
    # Near-duplicate of upright_dup from the 90° pass, lower score.
    dup_rot = rot90_points(
        [(120.5, 55.2), (180.2, 55.1), (180.1, 78.3), (120.3, 78.0)],
        1,
        height,
        width,
    )
    # Diagonal-ish box only from the 45° pass.
    diag_local = [(100.0, 110.0), (160.0, 118.0), (158.0, 140.0), (98.0, 132.0)]
    diag_padded = [(x + offset_x, y + offset_y) for x, y in diag_local]
    diag_rot = transform_points(diag_padded, canvas, 45.0)
    # Padding-only box that must be dropped after invert (stays in the border).
    pad_only = [
        (1.0, 1.0),
        (10.0, 1.0),
        (10.0, 10.0),
        (1.0, 10.0),
    ]

    def _clip_poly(
        polygon: list[tuple[float, float]] | list[list[float]], w: int, h: int
    ) -> list[list[float]]:
        # The real service clips OBB corners to the submitted image before answering.
        return [
            [min(w - 1.0, max(0.0, float(x))), min(h - 1.0, max(0.0, float(y)))]
            for x, y in polygon
        ]

    payloads: list[dict[str, object]] = []

    def yolo(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        payloads.append(body)
        image = Image.open(BytesIO(b64decode(body["image_base64"])))
        w, h = image.size
        if (w, h) == (width, height):
            answer = {
                "width": w,
                "height": h,
                "model": YOLO_TEXT_MODEL,
                "polygons": [
                    _clip_poly(upright_unique, w, h),
                    _clip_poly(upright_dup, w, h),
                ],
                "scores": [0.91, 0.80],
            }
        elif (w, h) == rot90.size:
            answer = {
                "width": w,
                "height": h,
                "model": YOLO_TEXT_MODEL,
                "polygons": [_clip_poly(steep_rot, w, h), _clip_poly(dup_rot, w, h)],
                "scores": [0.88, 0.55],
            }
        elif (w, h) == (canvas, canvas):
            answer = {
                "width": w,
                "height": h,
                "model": YOLO_TEXT_MODEL,
                "polygons": [_clip_poly(diag_rot, w, h), _clip_poly(pad_only, w, h)],
                "scores": [0.77, 0.99],
            }
        else:
            raise AssertionError(f"unexpected request size {w}x{h}")
        return httpx.Response(200, json=answer)

    client = httpx.AsyncClient(transport=httpx.MockTransport(yolo))
    with serve_client(client):
        detector = YoloTextDetector(
            SecretStr("scoped-test-key"),
            timeout_ms=5_000,
            max_retries=0,
            confidence=0.1,
            scale=0.5,
            inference_passes="upright_90_45",
        )
        regions = await detector.detect(png, width=width, height=height)

    assert [body["scale"] for body in payloads] == [0.5, 0.5, scale_45]
    assert all("inference_passes" not in body for body in payloads)
    assert detector.cache_identity().options_payload()["inference_passes"] == (
        "upright_90_45"
    )

    assert len(regions) == 4
    scores = sorted(region.score or 0.0 for region in regions)
    assert scores == _approx([0.77, 0.80, 0.88, 0.91])

    by_score = {region.score: region.polygon for region in regions}
    assert by_score[0.91] == [
        (40.0, 50.0),
        (90.0, 50.0),
        (90.0, 70.0),
        (40.0, 70.0),
    ]
    restored_steep = invert_rot90_points(steep_rot, 1, height, width)
    for got, expected in zip(by_score[0.88], restored_steep, strict=True):
        assert got == _approx(expected, abs=1e-9)
    restored_diag = invert_rot45_points(diag_rot, canvas, offset_x, offset_y)
    for got, expected in zip(by_score[0.77], restored_diag, strict=True):
        assert got == _approx(expected, abs=1e-6)
    # Higher-scoring upright duplicate wins over the rotated near-copy.
    assert by_score[0.80] == [
        (120.0, 55.0),
        (180.0, 55.0),
        (180.0, 78.0),
        (120.0, 78.0),
    ]
    assert rotated45.size == (canvas, canvas)


async def test_yolo_text_two_pass_keeps_single_pass_behavior_for_upright_only() -> None:
    from grafy_plugin_ai.litellm_ocr.yolo_text import YoloTextDetector

    captured: list[httpx.Request] = []

    def yolo(request: httpx.Request) -> httpx.Response:
        captured.append(request)
        return httpx.Response(200, json=_yolo_answer())

    client = httpx.AsyncClient(transport=httpx.MockTransport(yolo))
    with serve_client(client):
        detector = YoloTextDetector(
            SecretStr("scoped-test-key"),
            timeout_ms=5_000,
            max_retries=0,
            confidence=0.1,
            scale=0.5,
            inference_passes="upright",
        )
        regions = await detector.detect(_png(), width=2, height=2)

    assert len(captured) == 1
    assert len(regions) == 1
