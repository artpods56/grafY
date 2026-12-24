from collections.abc import Mapping
from typing import Literal, TypedDict, Unpack
from uuid import UUID

import pytest
from grafy_api.features.credentials.service import CredentialService
from grafy_api.features.node_secrets.service import NodeSecretService
from grafy_api.features.node_secrets.state import NodeSecretState
from grafy_core.domain.collaboration import (
    ProjectHead,
)
from grafy_core.domain.credentials import (
    SharedCredentialBindingMode,
)
from grafy_core.domain.errors import CollaborationHeadConflictError, NotFoundError
from grafy_core.domain.graph_documents import GraphDocument, GraphNode, GraphPoint
from grafy_core.domain.node_secrets import JsonValue
from grafy_core.kernel.project import GraphDefinition, ProjectDocument
from grafy_core.plugins import PluginRegistry
from grafy_core.ports.node_secrets import (
    NodeSecretUnavailableError,
)
from grafy_plugin_ai.llm.plugin import LLM
from grafy_shared.config import ProviderSecretsConfig
from grafy_testkit.fakes.node_secrets import NodeSecretsUnitOfWork
from pydantic import SecretStr

WORKSPACE = UUID(int=301)
PROJECT = UUID(int=302)
DEPENDENCIES: dict[str, JsonValue] = {}


class BindingOverrides(TypedDict, total=False):
    workspace_id: UUID
    project_id: UUID
    graph_id: str
    node_id: str
    name: str
    mode: SharedCredentialBindingMode | Literal["none"]
    credential_id: UUID | None
    actor_user_id: UUID
    expected_head_sequence: int


class ResolutionArguments(TypedDict):
    workspace_id: UUID
    project_id: UUID
    graph_id: str
    node_id: str
    name: str
    dependencies: Mapping[str, JsonValue]


class SecretUow(NodeSecretsUnitOfWork):
    def __init__(self) -> None:
        super().__init__(
            ProjectHead(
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
                                        operator_id="llm.structured_extractor.provider",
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
        )


type Harness = tuple[SecretUow, NodeSecretService]


@pytest.fixture
def harness() -> Harness:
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
            _env_file=None,  # pyright: ignore[reportCallIssue]
            openai_api_key=SecretStr("server-key"),
            openai_base_url="https://llm.example/v1",
        ),
    )
    return uow, service


async def bind(
    service: NodeSecretService, **overrides: Unpack[BindingOverrides]
) -> NodeSecretState:
    return await service.set_shared_binding(
        workspace_id=overrides.get("workspace_id", WORKSPACE),
        project_id=overrides.get("project_id", PROJECT),
        graph_id=overrides.get("graph_id", "main"),
        node_id=overrides.get("node_id", "llm"),
        name=overrides.get("name", "api_key"),
        mode=overrides.get("mode", SharedCredentialBindingMode.DEPLOYMENT_DEFAULT),
        credential_id=overrides.get("credential_id", None),
        actor_user_id=overrides.get("actor_user_id", UUID(int=304)),
        expected_head_sequence=overrides.get("expected_head_sequence", 2),
    )


def resolution(
    *, dependencies: Mapping[str, JsonValue] = DEPENDENCIES
) -> ResolutionArguments:
    return {
        "workspace_id": WORKSPACE,
        "project_id": PROJECT,
        "graph_id": "main",
        "node_id": "llm",
        "name": "api_key",
        "dependencies": dependencies,
    }


async def test_project_secret_round_trip_and_revoke(harness: Harness):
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


async def test_project_secret_is_workspace_scoped_and_sequence_guarded(
    harness: Harness,
):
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


async def test_bound_default_revision_requires_matching_saved_dependencies(
    harness: Harness,
):
    _, service = harness
    await bind(service)
    revision = await service.cache_revision(**resolution())
    assert revision.startswith("default:")
    assert await service.cache_revision(**resolution()) == revision
    with pytest.raises(NodeSecretUnavailableError, match="does not match"):
        await service.resolve_secret(
            **resolution(dependencies={"base_url": "https://other.example"})
        )
    await bind(service, mode="none")
    with pytest.raises(NodeSecretUnavailableError, match="not configured"):
        await service.cache_revision(**resolution())
