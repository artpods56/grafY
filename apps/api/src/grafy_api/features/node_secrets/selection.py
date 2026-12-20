"""Shared credential selection, validation, and projected binding state."""

from collections.abc import Mapping
from typing import Literal, TypeGuard
from uuid import UUID

from grafy_api.features.credentials.errors import CredentialValueError
from grafy_core.domain.credentials import (
    EncryptedCredential,
    NodeSharedCredentialBinding,
    SharedCredentialBindingMode,
)
from grafy_core.domain.errors import NotFoundError
from grafy_core.ports.node_secrets import (
    NodeSecretUnavailableError,
    NodeSecretUnitOfWorkPort,
)

from grafy_api.features.node_secrets.binding import NodeSecretBinding
from grafy_api.features.node_secrets.contracts import NodeSecretCredentialVault
from grafy_api.features.node_secrets.state import NodeSecretSource, NodeSecretState


class NodeSecretSelection:
    """Read and validate the credential choice for one node secret binding."""

    def __init__(self, *, credentials: NodeSecretCredentialVault | None) -> None:
        self._credentials = credentials

    def credential_service(self) -> NodeSecretCredentialVault:
        if self._credentials is None:
            raise NodeSecretUnavailableError("The credential vault is unavailable")
        return self._credentials

    async def validate(
        self,
        uow: NodeSecretUnitOfWorkPort,
        binding: NodeSecretBinding,
        mode: SharedCredentialBindingMode | Literal["none"],
        credential_id: UUID | None,
    ) -> None:
        if (mode == "credential") != (credential_id is not None):
            raise CredentialValueError("Credential mode requires a credential ID")
        if credential_id is not None:
            row = await uow.credentials.get_by_id(credential_id)
            if not self.can_select(row, binding):
                raise NotFoundError("Credential", str(credential_id))

    @staticmethod
    def can_select(
        row: EncryptedCredential | None,
        binding: NodeSecretBinding,
    ) -> TypeGuard[EncryptedCredential]:
        if row is None or row.provider_kind != binding.declaration.provider_kind:
            return False
        return row.workspace_id == binding.workspace_id

    async def load(
        self,
        uow: NodeSecretUnitOfWorkPort,
        binding: NodeSecretBinding,
    ) -> tuple[NodeSharedCredentialBinding | None, dict[UUID, EncryptedCredential]]:
        if self._credentials is None:
            return None, {}
        shared = await uow.node_credential_selections.get_shared_binding(*binding.key)
        records: dict[UUID, EncryptedCredential] = {}
        if shared is not None and shared.credential_id is not None:
            row = await uow.credentials.get_by_id(shared.credential_id)
            if row is not None:
                records[row.id] = row
        return shared, records

    def selected_record(
        self,
        binding: NodeSecretBinding,
        shared: NodeSharedCredentialBinding | None,
        records: Mapping[UUID, EncryptedCredential],
    ) -> EncryptedCredential | Literal["deployment_default"] | None:
        if shared is None:
            return None
        if shared.mode == SharedCredentialBindingMode.DEPLOYMENT_DEFAULT:
            return "deployment_default"
        record = records.get(shared.credential_id) if shared.credential_id else None
        if self.can_select(record, binding):
            return record
        raise NodeSecretUnavailableError("The shared credential is unavailable")

    def state(
        self,
        binding: NodeSecretBinding,
        shared: NodeSharedCredentialBinding | None,
        records: Mapping[UUID, EncryptedCredential],
        *,
        default_available: bool,
    ) -> NodeSecretState:
        shared_record = (
            records.get(shared.credential_id)
            if shared and shared.credential_id
            else None
        )
        if not self.can_select(shared_record, binding):
            shared_record = None
        source: NodeSecretSource = "none"
        effective: EncryptedCredential | None = None
        try:
            choice = self.selected_record(binding, shared, records)
            if isinstance(choice, EncryptedCredential):
                self.credential_service().unseal_record(
                    choice, dependencies=binding.dependencies
                )
                effective = choice
                source = "shared_credential"
            elif choice == "deployment_default" and default_available:
                source = "deployment_default"
        except NodeSecretUnavailableError:
            pass
        return NodeSecretState(
            node_id=binding.node_id,
            name=binding.name,
            configured=source != "none",
            provider_kind=binding.declaration.provider_kind,
            effective_source=source,
            effective_credential_id=effective.id if effective else None,
            effective_credential_label=effective.label if effective else None,
            effective_verification_status=effective.verification_status
            if effective
            else None,
            shared_binding_mode=shared.mode if shared else "none",
            shared_credential_id=shared_record.id if shared_record else None,
            shared_credential_label=shared_record.label if shared_record else None,
            shared_credential_missing=shared is not None
            and shared.mode == "credential"
            and shared_record is None,
            deployment_default_available=default_available,
            supports_verification=binding.declaration.verifier is not None,
        )
