"""CRAFT and Paddle report provider calls on the active node."""

import json

import pytest
from pydantic import SecretStr

from grafy_core.nodes import bind_active_node
from grafy_core.providers.http import ProviderRequest
from grafy_plugin_ai.litellm_ocr.craft import CRAFT_MODEL, CraftDetector
from grafy_plugin_ai.litellm_ocr.paddle_recognizer import (
    PADDLE_MODEL,
    PaddleCyrillicRecognizer,
)
from grafy_testkit.fakes.progress import Reporter, context_for, messages_of


async def test_craft_and_paddle_report_the_provider_call(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def craft_post(request: ProviderRequest) -> bytes:
        del request
        return json.dumps(
            {
                "width": 8,
                "height": 8,
                "model": CRAFT_MODEL,
                "polygons": [[[0.0, 0.0], [4.0, 0.0], [4.0, 4.0]]],
            }
        ).encode()

    async def paddle_post(request: ProviderRequest) -> bytes:
        images: list[str] = request.payload["images_base64"]
        assert images
        return json.dumps(
            {
                "results": [
                    {"text": "а", "confidence": 0.9, "model": PADDLE_MODEL}
                    for _ in images
                ]
            }
        ).encode()

    monkeypatch.setattr("grafy_plugin_ai.litellm_ocr.craft.post_json", craft_post)
    monkeypatch.setattr(
        "grafy_plugin_ai.litellm_ocr.paddle_recognizer.post_json", paddle_post
    )

    reporter = Reporter()
    context = context_for(reporter)
    detector = CraftDetector(
        SecretStr("scoped-test"),
        timeout_ms=1_000,
        max_retries=0,
        text_threshold=0.7,
        link_threshold=0.4,
        low_text=0.4,
    )
    quiet = await detector.detect(b"png", width=8, height=8)
    async with bind_active_node(context):
        found = await detector.detect(b"png", width=8, height=8)
    assert len(quiet) == 1
    assert len(found) == 1
    assert messages_of(reporter) == ["Calling CRAFT…"]

    paddle = Reporter()
    recognizer = PaddleCyrillicRecognizer(
        SecretStr("scoped-test"), timeout_ms=1_000, max_retries=0
    )
    async with bind_active_node(context_for(paddle)):
        readings = await recognizer.recognize([b"crop"] * 9)
    assert len(readings) == 9
    assert messages_of(paddle) == ["Calling Cyrillic OCR…"] * 3
    assert [event[1:] for event in paddle.events] == [(0, 9), (8, 9), (9, 9)]

    empty = Reporter()
    async with bind_active_node(context_for(empty)):
        assert await recognizer.recognize([]) == []
    assert empty.events == []
