import base64
from typing import ClassVar, override
from uuid import UUID

from grafy_api.features.credentials.service import CredentialService
from grafy_api.features.node_secrets.service import NodeSecretService
from grafy_core.application.project_creation import MAIN_GRAPH_ID, stage_project
from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.domain.graph_documents import (
    GraphDocument,
    GraphNode,
    GraphPoint,
)
from grafy_core.domain.plugin_capabilities import PluginRuntimeCapability
from grafy_core.domain.projects import Project
from grafy_core.kernel.project import GraphDefinition, ProjectDocument
from grafy_core.nodes import Node, NodeExecutionContext
from grafy_core.plugins import NodeSecretInput, Plugin, PluginRegistry
from grafy_core.ports.node_secrets import JsonValue
from grafy_persistence.database import Database
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork
from grafy_shared.config import ProviderSecretsConfig
from pydantic import SecretStr

from grafy_testkit.identity import (
    TEST_USER_ID,
)


class SecretTestConfig(NodeConfig):
    base_url: str
    model: str = "default-model"
    temperature: float = 0.0


class EmptyInput(NodeInput):
    pass


class EmptyOutput(NodeOutput):
    pass


SECRET_TEST_PLUGIN = Plugin(slug="test.node-secrets", title="Node secrets test")
WORKSPACE_ID = UUID("00000000-0000-0000-0000-000000000007")


@SECRET_TEST_PLUGIN.node(
    operator_id="test.secret-node",
    version=1,
    title="Secret node",
    secret_inputs=(
        NodeSecretInput(
            name="api_key",
            config_dependencies=("base_url",),
            title="API key",
        ),
    ),
    required_capabilities=(PluginRuntimeCapability.NODE_SECRETS,),
)
class SecretTestNode(Node[SecretTestConfig, EmptyInput, EmptyOutput]):
    """Provide a test node."""

    captured_contexts: ClassVar[list[NodeExecutionContext]] = []

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        _config: SecretTestConfig,
        _inputs: EmptyInput,
        /,
    ) -> EmptyOutput:
        self.captured_contexts.append(context)
        return EmptyOutput()


@SECRET_TEST_PLUGIN.node(
    operator_id="test.plain-node",
    version=1,
    title="Plain node",
)
class PlainTestNode(Node[NodeConfig, EmptyInput, EmptyOutput]):
    """Provide a test node."""

    captured_contexts: ClassVar[list[NodeExecutionContext]] = []

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        _config: NodeConfig,
        _inputs: EmptyInput,
        /,
    ) -> EmptyOutput:
        self.captured_contexts.append(context)
        return EmptyOutput()


def encryption_key(fill: bytes = b"k") -> SecretStr:
    return SecretStr(base64.b64encode(fill * 32).decode("ascii"))


def secret_document(
    *,
    base_url: str = "https://llm.example/v1",
    model: str = "default-model",
    temperature: float = 0.0,
    position: GraphPoint | None = None,
    operator_id: str = "test.secret-node",
) -> GraphDocument:
    return GraphDocument(
        nodes=(
            GraphNode(
                kind="builtin",
                id="llm",
                operator_id=operator_id,
                operator_version=1,
                config={
                    "base_url": base_url,
                    "model": model,
                    "temperature": temperature,
                },
                position=position or GraphPoint(x=0, y=0),
            ),
        )
    )


def credential_service(
    database: Database, registry: PluginRegistry, key: SecretStr | None = None
) -> CredentialService:
    return CredentialService(
        unit_of_work_factory=lambda: SqlAlchemyUnitOfWork(database.sessions),
        plugin_registry=registry,
        encryption_key=encryption_key() if key is None else key,
    )


def secret_service(
    database: Database,
    registry: PluginRegistry,
    *,
    key: SecretStr | None = None,
    providers: ProviderSecretsConfig | None = None,
) -> NodeSecretService:
    return NodeSecretService(
        unit_of_work_factory=lambda: SqlAlchemyUnitOfWork(database.sessions),
        plugin_registry=registry,
        credentials=credential_service(database, registry, key),
        provider_secrets=providers,
    )


async def create_credential(
    database: Database,
    registry: PluginRegistry,
    value: str,
    *,
    provider_kind: str = "generic",
    dependencies: dict[str, JsonValue] | None = None,
) -> UUID:
    credential = await credential_service(database, registry).create_shared(
        workspace_id=WORKSPACE_ID,
        created_by_user_id=TEST_USER_ID,
        label="Provider fixture",
        provider_kind=provider_kind,
        value=SecretStr(value),
        verify=False,
        verify_config=dependencies
        if dependencies is not None
        else {"base_url": "https://llm.example/v1"},
    )
    return credential.id


def secret_registry() -> PluginRegistry:
    registry = PluginRegistry()
    registry.install(SECRET_TEST_PLUGIN)
    registry.freeze()
    return registry


async def secret_project(
    database: Database,
    *,
    name: str = "Shared extraction",
    document: GraphDocument | None = None,
) -> UUID:
    """A staged Project whose main Graph holds the document under test."""

    project = Project(
        workspace_id=WORKSPACE_ID,
        name=name,
        created_by_user_id=TEST_USER_ID,
    )
    async with SqlAlchemyUnitOfWork(database.sessions) as uow:
        await stage_project(
            project,
            ProjectDocument(
                graphs=(
                    GraphDefinition(
                        id=MAIN_GRAPH_ID,
                        name="Main",
                        document=document
                        if document is not None
                        else secret_document(),
                    ),
                )
            ),
            projects=uow.projects,
            collaboration=uow.collaboration,
        )
        await uow.commit()
    return project.id
