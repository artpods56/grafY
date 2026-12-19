"""Typed in-memory support for node field and secret workflows."""

from copy import deepcopy
from datetime import datetime
from types import TracebackType
from typing import Self
from uuid import UUID

from grafy_core.domain.collaboration import (
    ProjectCheckpointMapping,
    ProjectCommandReceipt,
    ProjectHead,
)
from grafy_core.domain.credentials import (
    EncryptedCredential,
    NodeSharedCredentialBinding,
)
from grafy_core.ports.collaboration import CollaborationRepositoryPort
from grafy_core.ports.credentials import (
    CredentialRepositoryPort,
    NodeCredentialSelectionRepositoryPort,
)
from grafy_core.ports.node_secrets import (
    NodeSecretUnitOfWorkPort,
)
from grafy_core.ports.projects import ProjectRepositoryPort

type BindingKey = tuple[UUID, UUID, str, str, str]


class NodeSecretsUnitOfWork(
    NodeSecretUnitOfWorkPort,
    CollaborationRepositoryPort,
    CredentialRepositoryPort,
    NodeCredentialSelectionRepositoryPort,
):
    """In-memory credentials and graph bindings for one Project head."""

    def __init__(self, head: ProjectHead) -> None:
        self.head = head
        self.records: dict[BindingKey, NodeSharedCredentialBinding] = {}
        self.saved_credentials: dict[UUID, EncryptedCredential] = {}
        self._checkpoint()

    def _checkpoint(self) -> None:
        self._saved_head = deepcopy(self.head)
        self._saved_records = deepcopy(self.records)
        self._saved_credentials = deepcopy(self.saved_credentials)

    @property
    def projects(self) -> ProjectRepositoryPort:
        raise AssertionError("project storage is not used by these tests")

    @property
    def collaboration(self) -> CollaborationRepositoryPort:
        return self

    @property
    def node_credential_selections(self) -> NodeCredentialSelectionRepositoryPort:
        return self

    @property
    def credentials(self) -> CredentialRepositoryPort:
        return self

    async def __aenter__(self) -> Self:
        self._checkpoint()
        return self

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        traceback: TracebackType | None,
    ) -> None:
        await self.rollback()

    async def commit(self) -> None:
        self._checkpoint()

    async def rollback(self) -> None:
        self.records = deepcopy(self._saved_records)
        self.saved_credentials = deepcopy(self._saved_credentials)
        self.head = deepcopy(self._saved_head)

    async def get_head(
        self, workspace_id: UUID, project_id: UUID
    ) -> ProjectHead | None:
        return (
            self.head
            if (workspace_id, project_id)
            == (self.head.workspace_id, self.head.project_id)
            else None
        )

    lock_head = get_head

    async def add_head(self, head: ProjectHead) -> None:
        self.head = head

    async def save_head(self, head: ProjectHead) -> None:
        self.head = head

    async def remove_head(self, workspace_id: UUID, project_id: UUID) -> None:
        raise AssertionError("head removal is not used by these tests")

    async def get_receipt(
        self, workspace_id: UUID, project_id: UUID, command_id: UUID
    ) -> ProjectCommandReceipt | None:
        return None

    async def add_receipt(self, receipt: ProjectCommandReceipt) -> None:
        raise AssertionError("command receipts are not used by these tests")

    async def get_checkpoint_mapping(
        self,
        workspace_id: UUID,
        project_id: UUID,
        *,
        room_epoch: UUID,
        collaboration_sequence: int,
    ) -> ProjectCheckpointMapping | None:
        return None

    async def add_checkpoint_mapping(self, mapping: ProjectCheckpointMapping) -> None:
        raise AssertionError("checkpoint mappings are not used by these tests")

    async def upsert_shared_binding(self, binding: NodeSharedCredentialBinding) -> None:
        self.records[
            (
                binding.workspace_id,
                binding.project_id,
                binding.graph_id,
                binding.node_id,
                binding.name,
            )
        ] = binding

    async def get_shared_binding(
        self,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str,
        node_id: str,
        name: str,
    ) -> NodeSharedCredentialBinding | None:
        return self.records.get((workspace_id, project_id, graph_id, node_id, name))

    async def list_shared_bindings_for_graph(
        self, workspace_id: UUID, project_id: UUID, graph_id: str
    ) -> list[NodeSharedCredentialBinding]:
        return [
            secret
            for key, secret in self.records.items()
            if key[:3] == (workspace_id, project_id, graph_id)
        ]

    async def delete_shared_binding(
        self,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str,
        node_id: str,
        name: str,
    ) -> None:
        self.records.pop((workspace_id, project_id, graph_id, node_id, name), None)

    async def list_shared(
        self, workspace_id: UUID, provider_kind: str | None = None
    ) -> list[EncryptedCredential]:
        return sorted(
            (
                item
                for item in self.saved_credentials.values()
                if item.workspace_id == workspace_id
                and (provider_kind is None or item.provider_kind == provider_kind)
            ),
            key=lambda item: (item.label, item.id),
        )

    async def insert(self, record: EncryptedCredential) -> None:
        self.saved_credentials[record.id] = record

    async def get_by_id(self, credential_id: UUID) -> EncryptedCredential | None:
        return self.saved_credentials.get(credential_id)

    async def update(
        self, record: EncryptedCredential, *, expected_updated_at: datetime
    ) -> bool:
        previous = self.saved_credentials.get(record.id)
        if previous is None or previous.updated_at != expected_updated_at:
            return False
        self.saved_credentials[record.id] = record
        return True

    async def delete(self, credential_id: UUID) -> None:
        self.saved_credentials.pop(credential_id, None)
