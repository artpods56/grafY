from copy import deepcopy
import json
from uuid import UUID

import httpx
import pytest
from pydantic import SecretStr

from grafy_api.credentials import CredentialService
from grafy_api.node_secrets import NodeSecretService
from grafy_core.domain.collaboration import ProjectHead
from grafy_core.domain.credentials import (
    ProviderModelListStatus,
    SharedCredentialBindingMode,
)
from grafy_core.domain.errors import CollaborationHeadConflictError, NotFoundError
from grafy_core.domain.graph_documents import GraphDocument, GraphNode, GraphPoint
from grafy_core.kernel.project import GraphDefinition, ProjectDocument
from grafy_core.plugins import PluginRegistry
from grafy_core.ports.node_secrets import NodeSecretUnavailableError
from grafy_plugin_llm.openai_compatible import LLM
from grafy_shared.config import ProviderSecretsConfig

WORKSPACE = UUID(int=301)
PROJECT = UUID(int=302)
DEPENDENCIES: dict[str, object] = {}


class SecretUow:
    def __init__(self):
        self.collaboration = self
        self.node_credential_selections = self
        self.credentials = self
        self.records = {}
        self.head = ProjectHead(
            workspace_id=WORKSPACE,
            project_id=PROJECT,
            room_epoch=UUID(int=303),
            collaboration_sequence=2,
            checkpoint_sequence=0,
            checkpoint_revision=1,
            name="Secrets",
            document=ProjectDocument(
                graphs=(
                    GraphDefinition(
                        id="main",
                        name="Main",
                        document=GraphDocument(
                            nodes=(
                                GraphNode(
                                    id="llm",
                                    kind="builtin",
                                    operator_id="llm.openai_compatible.chat_completion",
                                    operator_version=1,
                                    position=GraphPoint(x=0, y=0),
                                    config=DEPENDENCIES,
                                ),
                            )
                        ),
                    ),
                )
            ),
        )

    async def __aenter__(self):
        self.before = deepcopy(self.records)
        return self

    async def __aexit__(self, exc_type, exc, traceback):
        if exc_type is not None:
            self.records = self.before

    async def commit(self):
        pass

    async def get_head(self, workspace_id, project_id):
        return self.head if (workspace_id, project_id) == (WORKSPACE, PROJECT) else None

    lock_head = get_head

    async def upsert_shared_binding(self, secret):
        self.records[
            (
                secret.workspace_id,
                secret.project_id,
                secret.graph_id,
                secret.node_id,
                secret.name,
            )
        ] = secret

    async def get_shared_binding(
        self, workspace_id, project_id, graph_id, node_id, name
    ):
        return self.records.get((workspace_id, project_id, graph_id, node_id, name))

    async def list_shared_bindings_for_graph(self, workspace_id, project_id, graph_id):
        return [
            secret
            for key, secret in self.records.items()
            if key[:3] == (workspace_id, project_id, graph_id)
        ]

    async def list_shared(self, workspace_id):
        return []

    async def delete_shared_binding(
        self, workspace_id, project_id, graph_id, node_id, name
    ):
        self.records.pop((workspace_id, project_id, graph_id, node_id, name), None)


@pytest.fixture
def harness():
    uow = SecretUow()
    registry = PluginRegistry()
    registry.install(LLM)
    service = NodeSecretService(
        unit_of_work_factory=lambda: uow,
        plugin_registry=registry,
        credentials=CredentialService(
            unit_of_work_factory=lambda: uow,
            plugin_registry=registry,
            encryption_key=None,
        ),
        provider_secrets=ProviderSecretsConfig(
            _env_file=None,
            openai_api_key=SecretStr("server-key"),
            openai_base_url="https://llm.example/v1",
        ),
    )
    return uow, service


async def bind(service, **overrides):
    arguments = dict(
        workspace_id=WORKSPACE,
        project_id=PROJECT,
        graph_id="main",
        node_id="llm",
        name="api_key",
        mode=SharedCredentialBindingMode.DEPLOYMENT_DEFAULT,
        credential_id=None,
        actor_user_id=UUID(int=304),
        expected_head_sequence=2,
    )
    arguments.update(overrides)
    return await service.set_shared_binding(**arguments)


def resolution():
    return dict(
        workspace_id=WORKSPACE,
        project_id=PROJECT,
        graph_id="main",
        node_id="llm",
        name="api_key",
        dependencies=DEPENDENCIES,
    )


async def test_project_secret_round_trip_and_revoke(harness):
    uow, service = harness
    assert (await service.status(WORKSPACE, PROJECT, "main")).secrets[
        0
    ].configured is False
    await bind(service)
    stored = next(iter(uow.records.values()))
    assert stored.project_id == PROJECT
    assert stored.graph_id == "main"
    assert (
        await service.resolve_secret(**resolution())
    ).get_secret_value() == "server-key"
    assert (await service.status(WORKSPACE, PROJECT, "main")).secrets[
        0
    ].configured is True
    await bind(service, mode="none")
    assert not uow.records
    with pytest.raises(NodeSecretUnavailableError, match="not configured"):
        await service.resolve_secret(**resolution())


async def test_project_secret_is_workspace_scoped_and_sequence_guarded(harness):
    uow, service = harness
    with pytest.raises(NotFoundError):
        await bind(service, workspace_id=UUID(int=999))
    with pytest.raises(NotFoundError):
        await bind(service, project_id=UUID(int=999))
    with pytest.raises(NotFoundError):
        await bind(service, graph_id="missing")
    with pytest.raises(CollaborationHeadConflictError):
        await bind(service, expected_head_sequence=1)
    assert uow.records == {}


async def test_bound_default_revision_requires_matching_saved_dependencies(harness):
    _, service = harness
    await bind(service)
    revision = await service.cache_revision(**resolution())
    assert revision.startswith("default:")
    assert await service.cache_revision(**resolution()) == revision
    with pytest.raises(NodeSecretUnavailableError, match="does not match"):
        await service.resolve_secret(
            **(resolution() | {"dependencies": {"base_url": "https://other.example"}})
        )
    await bind(service, mode="none")
    with pytest.raises(NodeSecretUnavailableError, match="not configured"):
        await service.cache_revision(**resolution())


async def test_list_models_uses_bound_credential_and_reports_capability():
    uow = SecretUow()
    registry = PluginRegistry()
    registry.install(LLM)

    def handler(request: httpx.Request) -> httpx.Response:
        assert str(request.url) == "https://llm.example/v1/models"
        assert request.headers["Authorization"] == "Bearer server-key"
        return httpx.Response(
            200,
            content=json.dumps(
                {
                    "data": [
                        {"id": "alpha-vision", "created": 200},
                        {"id": "leaked-server-key", "created": 150},
                        {"id": "beta-chat", "created": 100},
                    ]
                }
            ).encode(),
        )

    service = NodeSecretService(
        unit_of_work_factory=lambda: uow,
        plugin_registry=registry,
        credentials=CredentialService(
            unit_of_work_factory=lambda: uow,
            plugin_registry=registry,
            encryption_key=None,
            http_client_factory=lambda: httpx.AsyncClient(
                transport=httpx.MockTransport(handler)
            ),
        ),
        provider_secrets=ProviderSecretsConfig(
            _env_file=None,
            openai_api_key=SecretStr("server-key"),
            openai_base_url="https://llm.example/v1",
        ),
    )

    state = await service.status(WORKSPACE, PROJECT, "main")
    assert state.secrets[0].supports_model_listing is True

    await bind(service)
    result = await service.list_models(
        workspace_id=WORKSPACE,
        project_id=PROJECT,
        graph_id="main",
        node_id="llm",
        name="api_key",
        actor_user_id=UUID(int=304),
    )
    assert result.status == ProviderModelListStatus.OK
    assert result.models == ("alpha-vision", "beta-chat")
    assert all("server-key" not in model for model in result.models)
