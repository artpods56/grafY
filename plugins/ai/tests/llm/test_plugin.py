from importlib.metadata import requires
import json

import httpx
import pytest
from pydantic import SecretStr

from grafy_core.nodes.field_options import (
    DependentChoices,
    FieldOptionsContext,
    FieldOptionsStatus,
)
from grafy_core.plugins import (
    Plugin,
    PluginRegistrationError,
    PluginRegistry,
)
from grafy_core.ports.node_secrets import ResolvedNodeSecret
from grafy_plugin_ai.llm.openai_client import (
    list_openai_compatible_models,
    list_openai_compatible_vision_models,
)
from grafy_plugin_ai.llm.plugin import LLM


def test_manifest_loader_target_preserves_system_identity_and_freezes() -> None:
    registry = PluginRegistry()
    registry.install(LLM)
    registry.freeze()

    assert isinstance(LLM, Plugin)
    assert LLM.slug == "llm"
    assert LLM.title == "Language model"
    assert {registration.key for registration in LLM.nodes} == {
        ("llm.crop_reader.provider", 1),
        ("llm.ocr.provider", 1),
        ("llm.structured_extractor.provider", 1),
    }
    assert "grafy-core==0.1.0" in (requires("grafy-plugin-ai") or [])


def test_llm_nodes_offer_their_model_field_as_dynamic_options() -> None:
    nodes_by_id = {reg.key[0]: reg for reg in LLM.nodes}
    expected_providers = {
        "llm.ocr.provider": list_openai_compatible_vision_models,
        "llm.crop_reader.provider": list_openai_compatible_vision_models,
        "llm.structured_extractor.provider": list_openai_compatible_models,
    }
    for operator_id, expected_provider in expected_providers.items():
        registration = nodes_by_id[operator_id]
        schema = registration.node_class.config_contract.model.model_json_schema()
        assert schema["properties"]["model"]["x-grafy-dynamic-options"] is True
        assert registration.field_options["model"] is expected_provider


def test_plugin_rejects_field_options_for_an_unknown_config_field() -> None:
    from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
    from grafy_core.nodes import Node

    class Config(NodeConfig):
        model: str = "m"

    class Input(NodeInput):
        pass

    class Output(NodeOutput):
        pass

    class SampleNode(Node[Config, Input, Output]):
        """A node whose declared field options name nothing it has."""

    plugin = Plugin(slug="sample", title="Sample")
    with pytest.raises(PluginRegistrationError, match="missing config fields"):
        plugin.node(
            operator_id="sample.one",
            version=1,
            title="One",
            field_options={"not_a_field": list_openai_compatible_models},
        )(SampleNode)


def context_for(
    client: httpx.AsyncClient,
    *,
    base_url: str = "https://provider.example/v1",
    api_key: str = "test-key",
) -> FieldOptionsContext:
    return FieldOptionsContext(
        config={"model": "gpt-4.1-mini"},
        secrets={
            "api_key": ResolvedNodeSecret(
                value=SecretStr(api_key), config={"base_url": base_url}
            )
        },
        http_client=client,
    )


@pytest.mark.asyncio
async def test_model_field_options_are_unconfigured_without_a_key() -> None:
    async with httpx.AsyncClient() as client:
        result = await list_openai_compatible_models(
            FieldOptionsContext(config={}, secrets={}, http_client=client)
        )

    assert result.status == FieldOptionsStatus.UNCONFIGURED
    assert result.options == ()
    assert result.message == "Configure an API key to list provider models."


@pytest.mark.asyncio
async def test_model_field_options_filter_sort_and_cap() -> None:
    payload = {
        "data": [
            {"id": "text-embedding-3-small", "created": 999},
            {"id": "whisper-1", "created": 998},
            {"id": "model-old", "created": 100},
            {"id": "model-new", "created": 300},
            {"id": "model-mid", "created": 200},
            {"id": "model-new", "created": 300},
        ]
    }

    def handler(request: httpx.Request) -> httpx.Response:
        assert str(request.url) == "https://provider.example/v1/models"
        assert request.headers["Authorization"] == "Bearer test-key"
        return httpx.Response(200, content=json.dumps(payload).encode())

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        result = await list_openai_compatible_models(context_for(client), max_models=2)

    assert result.status == FieldOptionsStatus.OK
    assert [option.value for option in result.options] == ["model-new", "model-mid"]
    assert result.total_count == 3
    assert result.truncated is True


@pytest.mark.asyncio
async def test_model_field_options_report_auth_and_missing_endpoint() -> None:
    def unauthorized(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(401)

    async with httpx.AsyncClient(transport=httpx.MockTransport(unauthorized)) as client:
        rejected = await list_openai_compatible_models(
            context_for(client, api_key="bad-key")
        )
    assert rejected.status == FieldOptionsStatus.INVALID_CREDENTIAL

    def not_found(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(404)

    async with httpx.AsyncClient(transport=httpx.MockTransport(not_found)) as client:
        missing = await list_openai_compatible_models(context_for(client))
    assert missing.status == FieldOptionsStatus.UNREACHABLE
    assert missing.message == "Endpoint did not expose /models."


@pytest.mark.asyncio
async def test_vision_model_options_filter_by_image_modality_when_reported() -> None:
    with_modalities = {
        "data": [
            {
                "id": "text-only-model",
                "created": 300,
                "architecture": {"input_modalities": ["text"]},
            },
            {
                "id": "vision-model",
                "created": 200,
                "architecture": {"input_modalities": ["text", "image"]},
            },
        ]
    }
    without_modalities = {
        "data": [
            {"id": "generic-a", "created": 200},
            {"id": "generic-b", "created": 100},
        ]
    }

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(
            lambda _request: httpx.Response(
                200, content=json.dumps(with_modalities).encode()
            )
        )
    ) as client:
        filtered = await list_openai_compatible_vision_models(context_for(client))
    assert [opt.value for opt in filtered.options] == ["vision-model"]

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(
            lambda _request: httpx.Response(
                200, content=json.dumps(without_modalities).encode()
            )
        )
    ) as client:
        fallback = await list_openai_compatible_vision_models(context_for(client))
    assert [opt.value for opt in fallback.options] == ["generic-a", "generic-b"]


@pytest.mark.parametrize(
    ("metadata", "values", "default_label"),
    [
        (
            {
                "mandatory": False,
                "default_enabled": True,
                "default_effort": "xhigh",
                "supported_efforts": ["xhigh", "medium", "low", "none"],
            },
            ("none", "low", "medium", "xhigh"),
            "XHigh",
        ),
        (
            {
                "supported_efforts": None,
                "default_enabled": False,
                "default_effort": "high",
            },
            ("none", "minimal", "low", "medium", "high", "xhigh", "max"),
            "Off",
        ),
        (
            {"supported_efforts": None, "mandatory": True},
            ("minimal", "low", "medium", "high", "xhigh", "max"),
            "On",
        ),
        (
            {
                "supported_efforts": ["low", "none", "max"],
                "mandatory": True,
                "default_effort": "max",
            },
            ("low", "max"),
            "Max",
        ),
        (
            {
                "supported_efforts": ["low", "minimal", "low", "future"],
                "default_effort": "none",
            },
            ("minimal", "low"),
            "Off",
        ),
        ({"mandatory": False, "default_enabled": True}, (), "On"),
        ({"supported_efforts": ["medium"]}, ("medium",), None),
    ],
)
async def test_catalogue_maps_reasoning_metadata_to_the_model_option(
    metadata: dict[str, object],
    values: tuple[str, ...],
    default_label: str | None,
) -> None:
    model = {"id": "vision", "reasoning": metadata}
    transport = httpx.MockTransport(
        lambda _: httpx.Response(200, json={"data": [model]})
    )
    async with httpx.AsyncClient(transport=transport) as client:
        context = context_for(client, base_url="https://openrouter.ai/api/v1")

        result = await list_openai_compatible_vision_models(context)

    assert result.options[0].dependent_choices == (
        DependentChoices("reasoning_effort", values, default_label),
    )


@pytest.mark.parametrize(
    ("url", "expected"),
    [
        ("https://openrouter.ai/api/v1", (DependentChoices("reasoning_effort", ()),)),
        ("https://provider.example/v1", ()),
    ],
)
async def test_absent_reasoning_is_conclusive_only_on_a_known_catalogue(
    url: str, expected: tuple[DependentChoices, ...]
) -> None:
    transport = httpx.MockTransport(
        lambda _: httpx.Response(200, json={"data": [{"id": "plain"}]})
    )
    async with httpx.AsyncClient(transport=transport) as client:
        context = context_for(client, base_url=url)

        result = await list_openai_compatible_models(context)

    assert result.options[0].dependent_choices == expected


@pytest.mark.parametrize(
    "metadata",
    [
        {"supported_parameters": ["reasoning"]},
        {"reasoning": {"supported_efforts": "high"}},
        {"reasoning": {"supported_efforts": [False]}},
    ],
)
async def test_dynamic_or_unreadable_efforts_keep_the_fallback(
    metadata: dict[str, object],
) -> None:
    transport = httpx.MockTransport(
        lambda _: httpx.Response(200, json={"data": [{"id": "router", **metadata}]})
    )
    async with httpx.AsyncClient(transport=transport) as client:
        context = context_for(client, base_url="https://openrouter.ai/api/v1")

        result = await list_openai_compatible_models(context)

    assert result.options[0].dependent_choices == ()
