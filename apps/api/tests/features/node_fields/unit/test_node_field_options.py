import base64
import json
from collections.abc import Callable
from typing import TypedDict
from uuid import UUID

import httpx
import pytest
from grafy_api.features.credentials.service import CredentialService
from grafy_api.features.node_fields.service import (
    NodeFieldOptionsService,
    unsupported_field_options,
)
from grafy_api.features.node_secrets.service import NodeSecretService
from grafy_core.domain.collaboration import (
    ProjectHead,
)
from grafy_core.domain.credentials import (
    SharedCredentialBindingMode,
)
from grafy_core.domain.errors import NotFoundError
from grafy_core.domain.graph_documents import (
    CanvasNode,
    GraphPoint,
)
from grafy_core.kernel.project import CanvasDocument
from grafy_core.nodes.field_options import (
    DependentChoices,
    FieldOption,
    FieldOptionsResult,
    FieldOptionsStatus,
    redact_secrets,
)
from grafy_core.plugins import PluginRegistry
from grafy_plugin_ai.llm.plugin import LLM
from grafy_shared.config import ProviderSecretsConfig
from grafy_testkit.fakes.node_secrets import NodeSecretsUnitOfWork
from grafy_testkit.kernel.builders import make_node
from grafy_workbench.code.plugin import CODE
from pydantic import SecretStr

WORKSPACE = UUID(int=401)
PROJECT = UUID(int=402)
ACTOR = UUID(int=403)


class NodeAddress(TypedDict):
    node_id: str


NODE_ADDRESS: NodeAddress = {"node_id": "llm"}


class FieldOptionsArguments(TypedDict):
    field_name: str
    actor_user_id: UUID
    node_id: str


class FieldOptionsUow(NodeSecretsUnitOfWork):
    def __init__(self) -> None:
        super().__init__(
            ProjectHead(
                workspace_id=WORKSPACE,
                project_id=PROJECT,
                room_epoch=UUID(int=404),
                collaboration_sequence=2,
                checkpoint_sequence=0,
                checkpoint_revision=1,
                name="Options",
                document=CanvasDocument(
                    nodes=(
                        CanvasNode(
                            id="llm",
                            kind="builtin",
                            operator_id="llm.structured_extractor.provider",
                            operator_version=1,
                            position=GraphPoint(x=0, y=0),
                            config={},
                        ),
                    )
                ),
            )
        )


def build_service(
    uow: FieldOptionsUow,
    handler: Callable[[httpx.Request], httpx.Response],
) -> tuple[NodeSecretService, NodeFieldOptionsService]:
    registry = PluginRegistry()
    registry.install(LLM)
    credentials = CredentialService(
        unit_of_work_factory=lambda: uow,
        plugin_registry=registry,
        encryption_key=None,
        http_client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(handler)
        ),
    )
    node_secrets = NodeSecretService(
        unit_of_work_factory=lambda: uow,
        plugin_registry=registry,
        credentials=credentials,
        provider_secrets=ProviderSecretsConfig(
            _env_file=None,  # pyright: ignore[reportCallIssue]
            openai_api_key=SecretStr("server-key"),
            openai_base_url="https://llm.example/v1",
        ),
    )
    return node_secrets, NodeFieldOptionsService(
        node_secrets=node_secrets, credentials=credentials
    )


async def bind_default(node_secrets: NodeSecretService) -> None:
    await node_secrets.set_shared_binding(
        workspace_id=WORKSPACE,
        project_id=PROJECT,
        node_id="llm",
        name="api_key",
        mode=SharedCredentialBindingMode.DEPLOYMENT_DEFAULT,
        credential_id=None,
        actor_user_id=ACTOR,
        expected_head_sequence=2,
    )


def ask(field_name: str = "model", *, node_id: str = "llm") -> FieldOptionsArguments:
    return {
        "field_name": field_name,
        "actor_user_id": ACTOR,
        "node_id": node_id,
    }


async def test_options_use_the_bound_credential_and_hide_it_from_the_listing() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(
            200,
            content=json.dumps(
                {
                    "data": [
                        {"id": "alpha-vision", "created": 300},
                        {"id": "server-key-echo", "created": 200},
                        {"id": "beta-chat", "created": 100},
                    ]
                }
            ).encode(),
        )

    uow = FieldOptionsUow()
    node_secrets, service = build_service(uow, handler)
    await bind_default(node_secrets)

    result = await service.resolve_field_options(
        workspace_id=WORKSPACE, project_id=PROJECT, **ask()
    )

    assert seen[0].url == httpx.URL("https://llm.example/v1/models")
    assert seen[0].headers["Authorization"] == "Bearer server-key"
    assert result.status == FieldOptionsStatus.OK
    assert [option.value for option in result.options] == ["alpha-vision", "beta-chat"]
    assert result.message is None


async def test_options_are_unconfigured_when_nothing_is_bound() -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        raise AssertionError("an unconfigured node must not be dialled")

    uow = FieldOptionsUow()
    _, service = build_service(uow, handler)

    result = await service.resolve_field_options(
        workspace_id=WORKSPACE, project_id=PROJECT, **ask()
    )

    assert result.status == FieldOptionsStatus.UNCONFIGURED
    assert result.message == "Configure an API key to list provider models."


async def test_bound_shared_credential_options_can_be_bypassed_and_cleared() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(
            200, content=json.dumps({"data": [{"id": "live-model"}]}).encode()
        )

    uow = FieldOptionsUow()
    registry = PluginRegistry()
    registry.install(LLM)
    credentials = CredentialService(
        unit_of_work_factory=lambda: uow,
        plugin_registry=registry,
        encryption_key=SecretStr(base64.b64encode(bytes(range(32))).decode()),
        http_client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(handler)
        ),
        verify_limit=2,
    )
    node_secrets = NodeSecretService(
        unit_of_work_factory=lambda: uow,
        plugin_registry=registry,
        credentials=credentials,
    )
    service = NodeFieldOptionsService(
        node_secrets=node_secrets, credentials=credentials
    )
    saved = await credentials.create_shared(
        workspace_id=WORKSPACE,
        created_by_user_id=ACTOR,
        provider_kind="openai_compatible",
        label="Models",
        value=SecretStr("test-model-key"),
        verify=False,
        field_option_filters={"model": ["custom-model", "curated-model"]},
    )
    await node_secrets.set_shared_binding(
        workspace_id=WORKSPACE,
        project_id=PROJECT,
        **NODE_ADDRESS,
        name="api_key",
        mode=SharedCredentialBindingMode.CREDENTIAL,
        credential_id=saved.id,
        actor_user_id=ACTOR,
        expected_head_sequence=2,
    )
    for _ in range(3):
        curated = await service.resolve_field_options(
            workspace_id=WORKSPACE, project_id=PROJECT, **ask()
        )
        assert curated.curated
        assert curated.options == (
            FieldOption("custom-model"),
            FieldOption("curated-model"),
        )
    assert seen == []

    full = await service.resolve_field_options(
        workspace_id=WORKSPACE, project_id=PROJECT, include_all=True, **ask()
    )
    assert not full.curated
    assert full.options == (FieldOption("live-model"),)

    await credentials.update_shared(
        workspace_id=WORKSPACE, credential_id=saved.id, field_option_filters={}
    )
    default = await service.resolve_field_options(
        workspace_id=WORKSPACE, project_id=PROJECT, **ask()
    )
    assert default == full
    assert len(seen) == 2

    # A deliberately empty curated list is still curation: it offers nothing,
    # rather than falling back to the live catalog.
    await credentials.update_shared(
        workspace_id=WORKSPACE,
        credential_id=saved.id,
        field_option_filters={"model": []},
    )
    emptied = await service.resolve_field_options(
        workspace_id=WORKSPACE, project_id=PROJECT, **ask()
    )
    assert emptied.curated
    assert emptied.status == FieldOptionsStatus.OK
    assert emptied.options == ()
    assert emptied.total_count == 0
    assert len(seen) == 2


async def test_a_field_without_declared_options_says_so() -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        raise AssertionError("an undeclared field must not be dialled")

    uow = FieldOptionsUow()
    node_secrets, service = build_service(uow, handler)
    await bind_default(node_secrets)

    result = await service.resolve_field_options(
        workspace_id=WORKSPACE, project_id=PROJECT, **ask("temperature")
    )

    assert result == unsupported_field_options()


async def test_options_refuse_a_node_that_is_not_in_the_graph() -> None:
    uow = FieldOptionsUow()
    _, service = build_service(
        uow,
        lambda _request: httpx.Response(200, content=json.dumps({"data": []}).encode()),
    )

    with pytest.raises(NotFoundError):
        await service.resolve_field_options(
            workspace_id=WORKSPACE,
            project_id=PROJECT,
            **ask(node_id="absent"),
        )


def test_redact_secrets_handles_case_percent_encoding_labels_messages_and_short_keys() -> (
    None
):
    raw_result = FieldOptionsResult(
        status=FieldOptionsStatus.OK,
        options=(
            FieldOption(value="good-model", label="Good Model"),
            FieldOption(value="Server-Key-Upper"),
            FieldOption(value="encoded-server%2Dkey"),
            FieldOption(value="label-leak", label="uses SERVER-KEY"),
            FieldOption(
                value="choice-leak",
                dependent_choices=(DependentChoices("setting", ("server-key",)),),
            ),
            FieldOption(
                value="default-leak",
                dependent_choices=(DependentChoices("setting", (), "SERVER-KEY"),),
            ),
            FieldOption(
                value="field-leak",
                dependent_choices=(DependentChoices("server%2Dkey", ()),),
            ),
        ),
        total_count=7,
        truncated=False,
        message="failed for Server-Key",
    )
    redacted = redact_secrets(raw_result, ["", "server-key"])
    assert redacted.status == FieldOptionsStatus.OK
    assert redacted.options == (FieldOption(value="good-model", label="Good Model"),)
    assert redacted.total_count == 1
    assert redacted.truncated is False
    assert redacted.message is None

    short_secret_result = redact_secrets(raw_result, ["short"])
    assert short_secret_result.status == FieldOptionsStatus.UNREACHABLE
    assert short_secret_result.options == ()


async def test_invalid_saved_config_is_not_reported_as_unsupported() -> None:
    uow = FieldOptionsUow()
    bad_node = CanvasNode(
        id="llm",
        kind="builtin",
        operator_id="llm.structured_extractor.provider",
        operator_version=1,
        position=GraphPoint(x=0, y=0),
        config={"temperature": "not-a-float"},
    )
    uow.head = ProjectHead(
        workspace_id=WORKSPACE,
        project_id=PROJECT,
        room_epoch=uow.head.room_epoch,
        collaboration_sequence=uow.head.collaboration_sequence,
        checkpoint_sequence=uow.head.checkpoint_sequence,
        checkpoint_revision=uow.head.checkpoint_revision,
        name=uow.head.name,
        document=CanvasDocument(nodes=(bad_node,)),
    )
    _, service = build_service(
        uow,
        lambda _request: httpx.Response(200, content=json.dumps({"data": []}).encode()),
    )

    result = await service.resolve_field_options(
        workspace_id=WORKSPACE, project_id=PROJECT, **ask()
    )
    assert result.status == FieldOptionsStatus.UNCONFIGURED


async def test_unsupported_field_does_not_spend_verify_rate_budget() -> None:
    uow = FieldOptionsUow()
    registry = PluginRegistry()
    registry.install(LLM)
    credentials = CredentialService(
        unit_of_work_factory=lambda: uow,
        plugin_registry=registry,
        encryption_key=None,
        verify_limit=1,
        http_client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(
                lambda _request: httpx.Response(
                    200, content=json.dumps({"data": [{"id": "m1"}]}).encode()
                )
            )
        ),
    )
    node_secrets = NodeSecretService(
        unit_of_work_factory=lambda: uow,
        plugin_registry=registry,
        credentials=credentials,
        provider_secrets=ProviderSecretsConfig(
            _env_file=None,  # pyright: ignore[reportCallIssue]
            openai_api_key=SecretStr("server-key"),
            openai_base_url="https://llm.example/v1",
        ),
    )
    service = NodeFieldOptionsService(
        node_secrets=node_secrets, credentials=credentials
    )
    await bind_default(node_secrets)

    # Unsupported lookups should not consume the 1-request verify budget.
    for _ in range(3):
        res = await service.resolve_field_options(
            workspace_id=WORKSPACE, project_id=PROJECT, **ask("temperature")
        )
        assert res == unsupported_field_options()

    ok = await service.resolve_field_options(
        workspace_id=WORKSPACE, project_id=PROJECT, **ask("model")
    )
    assert ok.status == FieldOptionsStatus.OK


async def test_python_environment_picker_uses_deployment_slugs_and_titles() -> None:
    uow = FieldOptionsUow()
    uow.head.document = CanvasDocument(
        nodes=(make_node("runtime", operator_id="code.docker"),)
    )
    registry = PluginRegistry()
    registry.install(CODE)
    credentials = CredentialService(
        unit_of_work_factory=lambda: uow, plugin_registry=registry, encryption_key=None
    )
    secrets = NodeSecretService(
        unit_of_work_factory=lambda: uow,
        plugin_registry=registry,
        credentials=credentials,
        provider_secrets=ProviderSecretsConfig(),
    )
    options = (
        FieldOption("research", "Research Python"),
        FieldOption("small", "Small"),
    )
    service = NodeFieldOptionsService(
        node_secrets=secrets, credentials=credentials, python_environments=options
    )

    result = await service.resolve_field_options(
        workspace_id=WORKSPACE,
        project_id=PROJECT,
        **ask("environment", node_id="runtime"),
    )

    assert result.status == FieldOptionsStatus.OK
    assert result.options == options
    assert result.total_count == 2
