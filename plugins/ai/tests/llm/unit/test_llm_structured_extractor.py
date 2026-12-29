"""LLM structured extractor provider: registration, wire schema, and provider errors."""

import json
from collections.abc import Callable, Mapping
from io import BytesIO
from typing import cast
from uuid import UUID

import httpx
import pytest
from grafy_core.artifacts.documents import PdfFile, RasterImage
from grafy_core.contracts.extract import ExtractionRequest, StructuredExtractorFeature
from grafy_core.contracts.schema import validate_json_schema_value
from grafy_core.contracts.services import ServiceContractKey
from grafy_core.providers.egress import EgressPolicy
from grafy_plugin_ai.llm.openai_client import list_openai_compatible_models
from grafy_plugin_ai.llm.plugin import LLM
from grafy_plugin_ai.llm.structured_extractor import (
    STRUCTURED_EXTRACTOR_API_KEY,
    LlmStructuredExtractor,
    LlmStructuredExtractorConfig,
    LlmStructuredExtractorProviderError,
    LlmStructuredExtractorProviderNode,
)
from grafy_plugin_ai.llm.structured_extractor_sdk import (
    LlmStructuredExtractorSdkProvider,
    normalize_strict_schema,
)
from grafy_testkit.egress import (
    loopback_http_listener,
    trusted_loopback_destination,
)
from jsonschema import Draft202012Validator
from jsonschema.exceptions import ValidationError as JsonSchemaValidationError
from PIL import Image
from pydantic import SecretStr, ValidationError

WORKSPACE_ID = UUID("00000000-0000-0000-0000-000000000931")
API_KEY = "secret-provider-key"
SCHEMA = json.dumps(
    {
        "type": "object",
        "title": "person",
        "properties": {"name": {"type": "string"}},
        "required": ["name"],
    }
)


def _png_bytes() -> bytes:
    buffer = BytesIO()
    Image.new("RGB", (2, 2), (12, 34, 56)).save(buffer, format="PNG")
    return buffer.getvalue()


def _image() -> RasterImage:
    return RasterImage.from_content(
        _png_bytes(),
        content_type="image/png",
        filename="page.png",
    )


class RequestRecorder:
    def __init__(
        self,
        response: httpx.Response | Callable[[httpx.Request], httpx.Response],
    ) -> None:
        self._response = response
        self.requests: list[httpx.Request] = []

    def install(self, monkeypatch: pytest.MonkeyPatch) -> None:
        recorder = self

        async def send(
            client: httpx.AsyncClient,
            request: httpx.Request,
            *,
            stream: bool = False,
            auth: object = None,
            follow_redirects: object = None,
        ) -> httpx.Response:
            del stream, auth, follow_redirects
            return recorder.respond(client, request)

        monkeypatch.setattr(httpx.AsyncClient, "send", send)

    def respond(
        self, client: httpx.AsyncClient, request: httpx.Request
    ) -> httpx.Response:
        del client
        self.requests.append(request)
        response = (
            self._response(request) if callable(self._response) else self._response
        )
        response.request = request
        return response


def _provider(
    monkeypatch: pytest.MonkeyPatch,
    recorder: RequestRecorder,
) -> LlmStructuredExtractorSdkProvider:
    recorder.install(monkeypatch)
    return LlmStructuredExtractorSdkProvider()


def completion(
    content: str | None,
    *,
    refusal: str | None = None,
) -> httpx.Response:
    return httpx.Response(
        200,
        json={
            "id": "chatcmpl-extract",
            "object": "chat.completion",
            "created": 1_700_000_000,
            "model": "provider-model-2026-01",
            "choices": [
                {
                    "index": 0,
                    "finish_reason": "stop",
                    "message": {
                        "role": "assistant",
                        "content": content,
                        "refusal": refusal,
                    },
                }
            ],
            "usage": {"prompt_tokens": 10, "completion_tokens": 4, "total_tokens": 14},
        },
    )


def _payload(request: httpx.Request) -> dict[str, object]:
    parsed = json.loads(request.content)
    assert isinstance(parsed, dict)
    return cast(dict[str, object], parsed)


def test_provider_is_registered_with_a_curatable_model() -> None:
    registration = next(
        item
        for item in LLM.nodes
        if item.key == ("llm.structured_extractor.provider", 1)
    )
    assert registration.secret_inputs == (STRUCTURED_EXTRACTOR_API_KEY,)
    assert registration.secret_inputs[0].curatable_fields == ("model",)
    assert registration.field_options["model"] is list_openai_compatible_models
    port = LlmStructuredExtractorProviderNode.output_contract.ports["extractor"]
    assert port.service_contracts == (ServiceContractKey("extract.structured", 1),)
    assert port.service_features[0].features == ("image", "multimodal", "text")
    assert LlmStructuredExtractor.features == frozenset(
        {
            StructuredExtractorFeature.TEXT,
            StructuredExtractorFeature.IMAGE,
            StructuredExtractorFeature.MULTIMODAL,
        }
    )


def test_cache_identity_and_concurrency_follow_the_config() -> None:
    extractor = LlmStructuredExtractor(
        config=LlmStructuredExtractorConfig(
            model="gpt-4.1-mini-2025-04-14",
            temperature=0.2,
            reasoning_effort="none",
            max_concurrency=3,
            strict_schema=False,
        ),
        api_key=SecretStr(API_KEY),
        workspace_id=WORKSPACE_ID,
        provider=LlmStructuredExtractorSdkProvider(),
        base_url="https://api.openai.com/v1",
    )
    identity = extractor.cache_identity()
    assert identity.deployment == "openai_compatible:https://api.openai.com/v1"
    assert identity.revision == "gpt-4.1-mini-2025-04-14"
    assert extractor.max_concurrency() == 3
    options = identity.options_payload()
    assert options["reasoning_effort"] == "none"
    assert options["temperature"] == 0.2
    assert options["strict_schema"] is False


def test_config_rejects_legacy_base_url() -> None:
    with pytest.raises(ValidationError) as exc_info:
        LlmStructuredExtractorConfig.model_validate(
            {"base_url": "https://legacy.example/v1", "model": "gpt-4.1-mini"}
        )

    errors = exc_info.value.errors()
    assert len(errors) == 1
    assert errors[0]["type"] == "extra_forbidden"
    assert errors[0]["loc"] == ("base_url",)


@pytest.mark.parametrize(
    "model",
    [
        "gpt-4.1-mini",
        "gpt-4o",
        "gpt-5-mini",
        "deepseek-v3",
        "custom@latest",
        "custom-2026-02-31",
        "custom-2026-01-03-preview",
    ],
)
def test_moving_or_unrecognized_models_bypass_provider_cache(model: str) -> None:
    extractor = LlmStructuredExtractor(
        config=LlmStructuredExtractorConfig(model=model),
        api_key=SecretStr(API_KEY),
        workspace_id=WORKSPACE_ID,
        provider=LlmStructuredExtractorSdkProvider(),
    )

    identity = extractor.cache_identity()

    assert identity.revision is None


@pytest.mark.parametrize(
    "model",
    [
        "gpt-5.4-2026-03-05",
        "custom-20260414",
        "custom@42",
        "custom:v2.1",
        "custom-v1.2.3",
    ],
)
def test_explicit_snapshots_use_the_full_model_id_as_revision(model: str) -> None:
    extractor = LlmStructuredExtractor(
        config=LlmStructuredExtractorConfig(model=model),
        api_key=SecretStr(API_KEY),
        workspace_id=WORKSPACE_ID,
        provider=LlmStructuredExtractorSdkProvider(),
    )

    identity = extractor.cache_identity()

    assert identity.revision == model


def test_strict_schema_requires_every_property_and_nulls_optional_ones() -> None:
    original: dict[str, object] = {
        "type": "object",
        "properties": {
            "name": {"type": "string"},
            "age": {"type": "integer"},
            "note": {"type": ["string", "null"]},
            "address": {
                "type": "object",
                "properties": {"city": {"type": "string"}},
            },
            "tag": {"anyOf": [{"type": "string"}, {"type": "number"}]},
        },
        "required": ["name"],
    }
    wire = normalize_strict_schema(original)
    assert "additionalProperties" not in original
    assert wire["additionalProperties"] is False
    assert wire["required"] == ["name", "age", "note", "address", "tag"]
    properties = cast(dict[str, object], wire["properties"])
    assert cast(dict[str, object], properties["name"])["type"] == "string"
    assert cast(dict[str, object], properties["age"])["type"] == ["integer", "null"]
    assert cast(dict[str, object], properties["note"])["type"] == ["string", "null"]
    address = cast(dict[str, object], properties["address"])
    assert address["additionalProperties"] is False
    assert address["required"] == ["city"]
    city = cast(
        dict[str, object],
        cast(dict[str, object], address["properties"])["city"],
    )
    assert city["type"] == ["string", "null"]
    tag = cast(dict[str, object], properties["tag"])
    options = cast(list[object], tag["anyOf"])
    assert cast(dict[str, object], options[1]) == {"type": "null"}


@pytest.mark.parametrize(
    "authored",
    [
        {"type": "string", "enum": ["low", "high"]},
        {"type": "string", "const": "fixed"},
    ],
)
def test_strict_schema_sends_a_required_fixed_values_property_unchanged(
    authored: dict[str, object],
) -> None:
    wire = normalize_strict_schema(
        {
            "type": "object",
            "properties": {"priority": authored},
            "required": ["priority"],
        }
    )
    properties = cast(dict[str, object], wire["properties"])
    assert properties["priority"] == authored


@pytest.mark.parametrize(
    ("authored", "listed_value", "unlisted_value"),
    [
        ({"type": "string", "enum": ["low", "high"]}, "low", "medium"),
        ({"type": ["string", "null"], "enum": ["low", "high"]}, "high", "medium"),
        ({"type": "string", "const": "fixed"}, "fixed", "other"),
    ],
)
def test_strict_schema_allows_null_for_an_optional_enum_or_const_property(
    authored: dict[str, object],
    listed_value: str,
    unlisted_value: str,
) -> None:
    wire = normalize_strict_schema(
        {"type": "object", "properties": {"priority": authored}, "required": []}
    )
    properties = cast(dict[str, object], wire["properties"])
    assert properties["priority"] == {"anyOf": [authored, {"type": "null"}]}
    validate = cast(
        Callable[[object], None],
        Draft202012Validator(wire).validate,
    )
    validate({"priority": None})
    validate({"priority": listed_value})
    with pytest.raises(JsonSchemaValidationError):
        validate({"priority": unlisted_value})


@pytest.mark.parametrize(
    "authored",
    [
        {"type": ["string", "null"], "enum": ["low", "high", None]},
        {"enum": ["low", "high", None]},
    ],
)
def test_strict_schema_keeps_an_optional_enum_that_already_allows_null(
    authored: dict[str, object],
) -> None:
    wire = normalize_strict_schema(
        {"type": "object", "properties": {"priority": authored}, "required": []}
    )
    properties = cast(dict[str, object], wire["properties"])
    assert properties["priority"] == authored


def test_strict_schema_nulls_optional_enums_inside_records_and_keeps_list_items() -> (
    None
):
    wire = normalize_strict_schema(
        {
            "type": "object",
            "properties": {
                "meta": {
                    "type": "object",
                    "properties": {
                        "priority": {"type": "string", "enum": ["low", "high"]}
                    },
                },
                "rows": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "state": {"type": "string", "enum": ["open", "done"]}
                        },
                    },
                },
                "tags": {
                    "type": "array",
                    "items": {"type": "string", "enum": ["red", "blue"]},
                },
            },
            "required": [],
        }
    )
    properties = cast(dict[str, object], wire["properties"])
    meta = cast(dict[str, object], properties["meta"])
    meta_priority = cast(
        dict[str, object],
        cast(dict[str, object], meta["properties"])["priority"],
    )
    assert meta_priority == {
        "anyOf": [{"type": "string", "enum": ["low", "high"]}, {"type": "null"}]
    }
    rows = cast(dict[str, object], properties["rows"])
    assert rows["type"] == ["array", "null"]
    row_state = cast(
        dict[str, object],
        cast(dict[str, object], cast(dict[str, object], rows["items"])["properties"])[
            "state"
        ],
    )
    assert row_state == {
        "anyOf": [{"type": "string", "enum": ["open", "done"]}, {"type": "null"}]
    }
    tags = cast(dict[str, object], properties["tags"])
    assert tags["type"] == ["array", "null"]
    assert tags["items"] == {"type": "string", "enum": ["red", "blue"]}


_RECORD_WITH_STATE: dict[str, object] = {
    "type": "object",
    "properties": {"state": {"type": "string", "enum": ["open", "done"]}},
}


@pytest.mark.parametrize(
    ("authored", "answered", "returned"),
    [
        pytest.param(
            {"anyOf": [_RECORD_WITH_STATE, {"type": "null"}]},
            {"state": None},
            {"value": {}},
            id="record-in-anyof",
        ),
        pytest.param(
            {"anyOf": [{"$ref": "#/$defs/Record"}, {"type": "null"}]},
            {"state": None},
            {"value": {}},
            id="referenced-record-in-anyof",
        ),
        pytest.param(
            {
                "anyOf": [
                    {"type": "array", "items": _RECORD_WITH_STATE},
                    {"type": "null"},
                ]
            },
            [{"state": None}, {"state": "open"}],
            {"value": [{}, {"state": "open"}]},
            id="records-in-a-list-in-anyof",
        ),
        pytest.param(
            {
                "type": "object",
                "properties": {"a": {"type": "string"}, "b": {"type": "string"}},
                "anyOf": [{"required": ["a"]}, {"required": ["b"]}],
            },
            {"a": "x", "b": None},
            {"value": {"a": "x"}},
            id="record-with-anyof-beside-its-fields",
        ),
        pytest.param(
            {"enum": ["x", None], "anyOf": [{"type": "string"}, {"type": "number"}]},
            None,
            {},
            id="listed-null-another-keyword-refuses",
        ),
        pytest.param(
            {"$ref": "#/$defs/NullableCode", "enum": ["x"]},
            None,
            {},
            id="reference-narrowed-by-its-own-enum",
        ),
        pytest.param(
            {"anyOf": [{"const": None}, {"type": "string", "enum": ["x"]}]},
            None,
            {"value": None},
            id="null-the-schema-allows-through-const",
        ),
    ],
)
async def test_strict_schema_answer_fits_the_authored_schema(
    monkeypatch: pytest.MonkeyPatch,
    authored: dict[str, object],
    answered: object,
    returned: dict[str, object],
) -> None:
    schema = {
        "type": "object",
        "properties": {"value": authored},
        "$defs": {
            "Record": _RECORD_WITH_STATE,
            "NullableCode": {"enum": ["x", None]},
        },
    }
    answer = {"value": answered}
    cast(
        Callable[[object], None],
        Draft202012Validator(normalize_strict_schema(schema)).validate,
    )(answer)
    recorder = RequestRecorder(completion(content=json.dumps(answer)))

    result = await _provider(monkeypatch, recorder).extract(
        request=ExtractionRequest(text="Report", json_schema=json.dumps(schema)),
        config=LlmStructuredExtractorConfig(strict_schema=True),
        api_key=SecretStr(API_KEY),
        workspace_id=WORKSPACE_ID,
    )

    assert result.data == returned


async def test_text_and_image_requests_use_strict_json_schema(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    recorder = RequestRecorder(completion(content='{"name": "Ada"}'))
    provider = _provider(monkeypatch, recorder)
    request = ExtractionRequest(
        text="Hello Ada",
        document=_image(),
        json_schema=SCHEMA,
        instructions="Prefer the printed name.",
        schema_name="person",
    )
    result = await provider.extract(
        request=request,
        config=LlmStructuredExtractorConfig(model="extract-model"),
        api_key=SecretStr(API_KEY),
        workspace_id=WORKSPACE_ID,
        base_url="https://gateway.example/v1",
    )
    assert result.data == {"name": "Ada"}
    assert result.model == "provider-model-2026-01"
    assert result.usage["total_tokens"] == 14
    payload = _payload(recorder.requests[0])
    assert payload["model"] == "extract-model"
    assert payload["max_completion_tokens"] == 16_384
    assert "reasoning_effort" not in payload
    messages = cast(list[object], payload["messages"])
    system = cast(dict[str, object], messages[0])
    assert system["role"] == "system"
    assert "Prefer the printed name." in str(system["content"])
    user = cast(dict[str, object], messages[1])
    encoded = json.dumps(user)
    assert "Hello Ada" in encoded
    assert "data:image/png;base64," in encoded
    response_format = cast(dict[str, object], payload["response_format"])
    json_schema = cast(dict[str, object], response_format["json_schema"])
    assert json_schema["name"] == "person"
    assert json_schema["strict"] is True
    schema = cast(dict[str, object], json_schema["schema"])
    assert schema["additionalProperties"] is False
    assert recorder.requests[0].headers["authorization"] == f"Bearer {API_KEY}"


async def test_pdf_is_rejected_before_any_request(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    recorder = RequestRecorder(completion(content="{}"))
    provider = _provider(monkeypatch, recorder)
    document = PdfFile.from_content(
        b"%PDF-1.4",
        content_type="application/pdf",
        filename="page.pdf",
    )
    with pytest.raises(
        LlmStructuredExtractorProviderError,
        match="does not support PDF documents yet",
    ):
        await provider.extract(
            request=ExtractionRequest(document=document, json_schema=SCHEMA),
            config=LlmStructuredExtractorConfig(),
            api_key=SecretStr(API_KEY),
            workspace_id=WORKSPACE_ID,
        )
    assert recorder.requests == []


@pytest.mark.parametrize(
    ("status_code", "guidance"),
    [
        (401, "configured API key"),
        (429, "rate limit or account quota"),
        (500, "currently unavailable"),
    ],
)
async def test_status_errors_hide_the_provider_body(
    monkeypatch: pytest.MonkeyPatch,
    status_code: int,
    guidance: str,
) -> None:
    echoed = f"provider echoed {API_KEY} in an error"
    recorder = RequestRecorder(httpx.Response(status_code, text=echoed))
    provider = _provider(monkeypatch, recorder)
    with pytest.raises(LlmStructuredExtractorProviderError, match=guidance) as captured:
        await provider.extract(
            request=ExtractionRequest(text="Ada", json_schema=SCHEMA),
            config=LlmStructuredExtractorConfig(model="extract-model"),
            api_key=SecretStr(API_KEY),
            workspace_id=WORKSPACE_ID,
        )
    message = str(captured.value)
    assert f"HTTP {status_code}" in message
    assert "extract-model" in message
    assert API_KEY not in message
    assert echoed not in message
    assert captured.value.__cause__ is None


async def test_refusal_and_invalid_json_hide_the_payload(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    refusal = f"private refusal {API_KEY}"
    recorder = RequestRecorder(completion(content="", refusal=refusal))
    provider = _provider(monkeypatch, recorder)
    with pytest.raises(
        LlmStructuredExtractorProviderError, match="was refused"
    ) as captured:
        await provider.extract(
            request=ExtractionRequest(text="Ada", json_schema=SCHEMA),
            config=LlmStructuredExtractorConfig(),
            api_key=SecretStr(API_KEY),
            workspace_id=WORKSPACE_ID,
        )
    assert refusal not in str(captured.value)

    invalid = f"not-json {API_KEY}"
    recorder = RequestRecorder(completion(content=invalid))
    provider = _provider(monkeypatch, recorder)
    with pytest.raises(
        LlmStructuredExtractorProviderError, match="invalid JSON"
    ) as bad:
        await provider.extract(
            request=ExtractionRequest(text="Ada", json_schema=SCHEMA),
            config=LlmStructuredExtractorConfig(),
            api_key=SecretStr(API_KEY),
            workspace_id=WORKSPACE_ID,
        )
    assert invalid not in str(bad.value)
    assert bad.value.__cause__ is None

    mismatched = json.dumps({"name": API_KEY})
    recorder = RequestRecorder(completion(content=json.dumps({"name": 1})))
    provider = _provider(monkeypatch, recorder)
    with pytest.raises(
        LlmStructuredExtractorProviderError, match="did not match"
    ) as mismatch:
        await provider.extract(
            request=ExtractionRequest(text="Ada", json_schema=SCHEMA),
            config=LlmStructuredExtractorConfig(),
            api_key=SecretStr(API_KEY),
            workspace_id=WORKSPACE_ID,
        )
    assert mismatched not in str(mismatch.value)
    assert "1" not in str(mismatch.value).split("model")[0]


async def test_local_server_is_dialed_only_when_egress_allows_it() -> None:
    body = completion(content='{"name": "Ada"}').content
    async with loopback_http_listener(body=body) as listener:
        request = ExtractionRequest(text="Ada", json_schema=SCHEMA)
        config = LlmStructuredExtractorConfig()

        async def read(policy: object) -> Mapping[str, object]:
            provider = LlmStructuredExtractorSdkProvider(
                egress_policy=policy,  # pyright: ignore[reportArgumentType]
            )
            result = await provider.extract(
                request=request,
                config=config,
                api_key=SecretStr(API_KEY),
                workspace_id=WORKSPACE_ID,
                base_url=f"{listener.base_url}/v1",
            )
            return result.data

        assert await read(trusted_loopback_destination()) == {"name": "Ada"}
        sent = listener.requests[0]
        assert sent.path == "/v1/chat/completions"
        assert sent.headers["authorization"] == f"Bearer {API_KEY}"

        with pytest.raises(
            LlmStructuredExtractorProviderError, match="may not be dialed"
        ) as raised:
            await read(EgressPolicy())
        assert "127.0.0.1" in str(raised.value)
        assert API_KEY not in str(raised.value)
        assert len(listener.requests) == 1


async def test_strict_schema_strips_synthesized_nulls_for_optional_non_nullable_fields(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    schema_builder_style = json.dumps(
        {
            "type": "object",
            "properties": {
                "title": {"type": "string"},
                "subtitle": {"type": ["string", "null"]},
                "tags": {"type": "array", "items": {"type": "string"}},
                "meta": {
                    "type": "object",
                    "properties": {"year": {"type": "integer"}},
                    "additionalProperties": False,
                },
            },
            "required": ["title"],
            "additionalProperties": False,
        }
    )
    recorder = RequestRecorder(
        completion(
            content=json.dumps(
                {
                    "title": "Warszawa",
                    "subtitle": None,
                    "tags": None,
                    "meta": None,
                }
            )
        )
    )
    provider = _provider(monkeypatch, recorder)

    result = await provider.extract(
        request=ExtractionRequest(text="Warszawa", json_schema=schema_builder_style),
        config=LlmStructuredExtractorConfig(strict_schema=True),
        api_key=SecretStr(API_KEY),
        workspace_id=WORKSPACE_ID,
    )

    assert result.data == {"title": "Warszawa", "subtitle": None}


async def test_strict_schema_round_trip_returns_an_absent_field_for_a_null_enum_value(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    authored = json.dumps(
        {
            "type": "object",
            "properties": {
                "title": {"type": "string"},
                "priority": {"type": "string", "enum": ["low", "high"]},
                "severity": {
                    "type": ["string", "null"],
                    "enum": ["mild", "severe", None],
                },
                "tags": {
                    "type": "array",
                    "items": {"type": "string", "enum": ["red", "blue"]},
                },
                "meta": {
                    "type": "object",
                    "properties": {
                        "state": {"type": "string", "enum": ["open", "done"]}
                    },
                },
                "rows": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "flag": {"type": "string", "enum": ["yes", "no"]}
                        },
                    },
                },
            },
            "required": ["title"],
        }
    )
    recorder = RequestRecorder(
        completion(
            content=json.dumps(
                {
                    "title": "Report",
                    "priority": None,
                    "severity": None,
                    "tags": None,
                    "meta": {"state": None},
                    "rows": [{"flag": None}, {"flag": "yes"}],
                }
            )
        )
    )
    provider = _provider(monkeypatch, recorder)

    result = await provider.extract(
        request=ExtractionRequest(text="Report", json_schema=authored),
        config=LlmStructuredExtractorConfig(strict_schema=True),
        api_key=SecretStr(API_KEY),
        workspace_id=WORKSPACE_ID,
    )

    assert result.data == {
        "title": "Report",
        "severity": None,
        "meta": {},
        "rows": [{}, {"flag": "yes"}],
    }
    validate_json_schema_value(authored, result.data)
    payload = _payload(recorder.requests[0])
    response_format = cast(dict[str, object], payload["response_format"])
    wire = cast(
        dict[str, object],
        cast(dict[str, object], response_format["json_schema"])["schema"],
    )
    wire_properties = cast(dict[str, object], wire["properties"])
    assert wire_properties["priority"] == {
        "anyOf": [{"type": "string", "enum": ["low", "high"]}, {"type": "null"}]
    }
    assert wire_properties["tags"] == {
        "type": ["array", "null"],
        "items": {"type": "string", "enum": ["red", "blue"]},
    }


async def test_openrouter_disables_reasoning_in_extraction(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    recorder = RequestRecorder(completion(content='{"name":"Ada"}'))
    provider = _provider(monkeypatch, recorder)

    await provider.extract(
        request=ExtractionRequest(text="Ada", json_schema=SCHEMA),
        config=LlmStructuredExtractorConfig(reasoning_effort="none"),
        api_key=SecretStr(API_KEY),
        workspace_id=WORKSPACE_ID,
        base_url="https://openrouter.ai/api/v1",
    )

    payload = _payload(recorder.requests[0])
    assert payload["reasoning"] == {"effort": "none"}
    assert "reasoning_effort" not in payload
