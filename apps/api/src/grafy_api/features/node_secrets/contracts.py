"""Leaf contracts for credentials used by node secret resolution."""

from collections.abc import Mapping
from typing import Protocol
from uuid import UUID

from grafy_core.domain.credentials import (
    CredentialVerificationResult,
    EncryptedCredential,
)
from grafy_core.domain.node_secrets import JsonValue
from pydantic import SecretStr


class NodeSecretCredentialVault(Protocol):
    def check_verify_rate(self, user_id: UUID) -> None: ...

    async def verify_candidate(
        self,
        *,
        provider_kind: str,
        value: SecretStr,
        config: Mapping[str, JsonValue] | None = None,
    ) -> CredentialVerificationResult: ...

    def unseal_record_with_config(
        self,
        record: EncryptedCredential,
        *,
        dependencies: Mapping[str, JsonValue] | None = None,
    ) -> tuple[SecretStr, dict[str, JsonValue]]: ...

    def unseal_record(
        self,
        record: EncryptedCredential,
        *,
        dependencies: Mapping[str, JsonValue] | None = None,
    ) -> SecretStr: ...
