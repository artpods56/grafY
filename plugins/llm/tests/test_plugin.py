from importlib.metadata import requires
import json

import httpx
import pytest
from pydantic import SecretStr

from grafy_core.domain.credentials import ProviderModelListStatus
from grafy_core.plugins import Plugin, PluginRegistry
from grafy_plugin_llm.openai_compatible import list_openai_compatible_models
from grafy_plugin_llm.plugin import LLM


def test_manifest_loader_target_preserves_system_identity_and_freezes() -> None:
    registry = PluginRegistry()
    registry.install(LLM)
    registry.freeze()

    assert isinstance(LLM, Plugin)
    assert LLM.slug == "external.llm"
    assert LLM.title == "Language model"
    assert {registration.key for registration in LLM.nodes} == {
        ("llm.crop_reader.provider", 1),
        ("llm.ocr.provider", 1),
        ("llm.openai_compatible.chat_completion", 1),
        ("prompt.message.create", 2),
    }
    assert "grafy-core==0.1.0" in (requires("grafy-plugin-llm") or [])


def test_llm_nodes_declare_provider_model_widget_and_lister() -> None:
    nodes_by_id = {reg.key[0]: reg for reg in LLM.nodes}
    for operator_id in (
        "llm.ocr.provider",
        "llm.crop_reader.provider",
        "llm.openai_compatible.chat_completion",
    ):
        registration = nodes_by_id[operator_id]
        schema = registration.node_class.config_contract.model.model_json_schema()
        assert schema["properties"]["model"]["x-grafy-widget"] == "provider-model"
        assert registration.secret_inputs[0].model_lister is list_openai_compatible_models


@pytest.mark.asyncio
async def test_list_openai_compatible_models_filters_sorts_and_caps() -> None:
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
        result = await list_openai_compatible_models(
            SecretStr("test-key"),
            {"base_url": "https://provider.example/v1"},
            client,
            max_models=2,
        )

    assert result.status == ProviderModelListStatus.OK
    assert result.models == ("model-new", "model-mid")
    assert result.total_count == 3
    assert result.truncated is True


@pytest.mark.asyncio
async def test_list_openai_compatible_models_handles_auth_and_missing_endpoint() -> None:
    def unauthorized(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(401)

    async with httpx.AsyncClient(transport=httpx.MockTransport(unauthorized)) as client:
        rejected = await list_openai_compatible_models(
            SecretStr("bad-key"),
            {"base_url": "https://provider.example/v1"},
            client,
        )
    assert rejected.status == ProviderModelListStatus.INVALID

    def not_found(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(404)

    async with httpx.AsyncClient(transport=httpx.MockTransport(not_found)) as client:
        missing = await list_openai_compatible_models(
            SecretStr("test-key"),
            {"base_url": "https://provider.example/v1"},
            client,
        )
    assert missing.status == ProviderModelListStatus.UNREACHABLE
    assert missing.message == "Endpoint did not expose /models."
