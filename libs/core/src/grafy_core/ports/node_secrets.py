from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Protocol
from uuid import UUID

from pydantic import SecretStr

from grafy_core.domain.node_secrets import (
    EncryptedNodeSecret,
    JsonValue,
)
from grafy_core.ports.credentials import (
    CredentialRepositoryPort,
    NodeCredentialSelectionRepositoryPort,
)
from grafy_core.ports.transactions import TransactionPort

if TYPE_CHECKING:
    from grafy_core.ports.projects import ProjectRepositoryPort
    from grafy_core.ports.collaboration import CollaborationRepositoryPort


class NodeSecretUnavailableError(RuntimeError):
    pass


@dataclass(frozen=True, slots=True)
class ResolvedNodeSecret:
    """A resolved node secret together with its non-secret bound config."""

    value: SecretStr
    config: Mapping[str, JsonValue] = field(default_factory=dict[str, JsonValue])


class NodeSecretResolverPort(Protocol):
    """Resolves one node secret by where the node sits in a Project.

    ``graph_id`` is ``None`` for a node outside any Graph, such as an unsaved
    preview; ``project_id`` is ``None`` for the same reason.
    """

    async def resolve_secret(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID | None,
        graph_id: str | None,
        node_id: str | None,
        name: str,
        dependencies: Mapping[str, JsonValue],
        actor_user_id: UUID | None = None,
    ) -> SecretStr: ...

    async def resolve_secret_with_config(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID | None,
        graph_id: str | None,
        node_id: str | None,
        name: str,
        dependencies: Mapping[str, JsonValue],
        actor_user_id: UUID | None = None,
    ) -> ResolvedNodeSecret: ...

    async def cache_revision(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID | None,
        graph_id: str | None,
        node_id: str | None,
        name: str,
        dependencies: Mapping[str, JsonValue],
    ) -> str: ...


class UnavailableNodeSecretResolver(NodeSecretResolverPort):
    async def resolve_secret(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID | None,
        graph_id: str | None,
        node_id: str | None,
        name: str,
        dependencies: Mapping[str, JsonValue],
        actor_user_id: UUID | None = None,
    ) -> SecretStr:
        del (
            workspace_id,
            project_id,
            graph_id,
            node_id,
            name,
            dependencies,
            actor_user_id,
        )
        raise NodeSecretUnavailableError("Node secrets are unavailable in this runtime")

    async def resolve_secret_with_config(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID | None,
        graph_id: str | None,
        node_id: str | None,
        name: str,
        dependencies: Mapping[str, JsonValue],
        actor_user_id: UUID | None = None,
    ) -> ResolvedNodeSecret:
        del (
            workspace_id,
            project_id,
            graph_id,
            node_id,
            name,
            dependencies,
            actor_user_id,
        )
        raise NodeSecretUnavailableError("Node secrets are unavailable in this runtime")

    async def cache_revision(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID | None,
        graph_id: str | None,
        node_id: str | None,
        name: str,
        dependencies: Mapping[str, JsonValue],
    ) -> str:
        del workspace_id, project_id, graph_id, node_id, name, dependencies
        raise NodeSecretUnavailableError("Node secrets are unavailable in this runtime")


class NodeSecretRepositoryPort(Protocol):
    async def upsert(self, secret: EncryptedNodeSecret) -> None: ...

    async def get(
        self,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str,
        node_id: str,
        name: str,
    ) -> EncryptedNodeSecret | None: ...

    async def list_for_graph(
        self,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str,
    ) -> list[EncryptedNodeSecret]: ...

    async def remove(
        self,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str,
        node_id: str,
        name: str,
    ) -> None: ...


class NodeSecretUnitOfWorkPort(TransactionPort, Protocol):
    @property
    def projects(self) -> "ProjectRepositoryPort": ...

    @property
    def collaboration(self) -> "CollaborationRepositoryPort": ...

    @property
    def node_secrets(self) -> NodeSecretRepositoryPort: ...

    @property
    def credentials(self) -> CredentialRepositoryPort: ...

    @property
    def node_credential_selections(self) -> NodeCredentialSelectionRepositoryPort: ...
