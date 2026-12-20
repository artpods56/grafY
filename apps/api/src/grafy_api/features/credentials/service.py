"""Compose the credential vault's public API from its owned collaborators."""

from collections.abc import Callable, Mapping
from time import monotonic
from typing import NotRequired, TypedDict, Unpack
from uuid import UUID

import httpx
from grafy_core.domain.credentials import (
    CredentialVerificationResult,
    EncryptedCredential,
)
from grafy_core.domain.node_secrets import JsonValue
from grafy_core.providers.egress import EgressPolicy
from grafy_core.nodes.field_options import FieldOptionsResult, NodeFieldOptionsProvider
from grafy_core.plugins import CredentialVerifier, PluginRegistry
from grafy_core.ports.node_secrets import (
    NodeSecretUnitOfWorkPort,
    ResolvedNodeSecret,
)
from pydantic import SecretStr

from grafy_api.features.credentials.field_options import CredentialFieldOptions
from grafy_api.features.credentials.records import CredentialRecordCodec
from grafy_api.features.credentials.verification import (
    CredentialVerification,
    credential_http_client_factory,
)
from grafy_api.features.credentials.workflow import CredentialView, CredentialWorkflow


class _SaveOptions(TypedDict, total=False):
    verify: bool
    save_if_unverified: bool
    verify_config: Mapping[str, JsonValue] | None
    field_option_filters: Mapping[str, list[str]] | None


class _CreateOptions(_SaveOptions):
    provider_kind: str
    label: str
    value: SecretStr


class _UpdateOptions(_SaveOptions):
    label: NotRequired[str | None]
    value: NotRequired[SecretStr | None]


class CredentialService:
    def __init__(
        self,
        *,
        unit_of_work_factory: Callable[[], NodeSecretUnitOfWorkPort],
        plugin_registry: PluginRegistry,
        encryption_key: SecretStr | None,
        egress_policy: EgressPolicy | None = None,
        http_client_factory: Callable[[], httpx.AsyncClient] | None = None,
        verify_limit: int = 20,
        verify_window_seconds: float = 60,
        clock: Callable[[], float] = monotonic,
    ) -> None:
        verifiers: dict[str, CredentialVerifier | None] = {}
        dependencies: dict[str, set[str]] = {}
        option_providers: dict[
            str, dict[str, tuple[str, NodeFieldOptionsProvider]]
        ] = {}
        for node in plugin_registry.nodes:
            for declaration in node.secret_inputs:
                kind = declaration.provider_kind
                dependencies.setdefault(kind, set()).update(
                    declaration.config_dependencies
                )
                if declaration.verifier is not None or kind not in verifiers:
                    verifiers[kind] = declaration.verifier
                for name in declaration.curatable_fields:
                    option_providers.setdefault(kind, {}).setdefault(
                        name, (declaration.name, node.field_options[name])
                    )

        self._records = CredentialRecordCodec(
            encryption_key=encryption_key,
            dependencies=dependencies,
        )
        http_factory = credential_http_client_factory(
            egress_policy=egress_policy,
            http_client_factory=http_client_factory,
        )
        self._verification = CredentialVerification(
            verifiers=verifiers,
            plaintext=self._records.plaintext,
            http_client_factory=http_factory,
            verify_limit=verify_limit,
            verify_window_seconds=verify_window_seconds,
            clock=clock,
        )
        self._field_options = CredentialFieldOptions(
            providers=option_providers,
            http_client_factory=http_factory,
            check_verify_rate=self._verification.check_verify_rate,
        )
        self._workflow = CredentialWorkflow(
            unit_of_work_factory=unit_of_work_factory,
            records=self._records,
            verification=self._verification,
            field_options=self._field_options,
        )

    def check_verify_rate(self, user_id: UUID) -> None:
        self._verification.check_verify_rate(user_id)

    def supports_verification(self, provider_kind: str) -> bool:
        return self._verification.supports_verification(provider_kind)

    def curatable_fields(self, provider_kind: str) -> list[str]:
        return self._field_options.curatable_fields(provider_kind)

    def field_option_filters(self, record: EncryptedCredential) -> dict[str, list[str]]:
        return self._field_options.field_option_filters(record)

    async def list_provider_field_options(
        self,
        *,
        provider: NodeFieldOptionsProvider,
        config: Mapping[str, JsonValue],
        secrets: Mapping[str, ResolvedNodeSecret],
        actor_user_id: UUID,
    ) -> FieldOptionsResult:
        return await self._field_options.list_provider(
            provider=provider,
            config=config,
            secrets=secrets,
            actor_user_id=actor_user_id,
        )

    async def list_saved_field_options(
        self,
        *,
        workspace_id: UUID,
        credential_id: UUID,
        field_name: str,
        actor_user_id: UUID,
    ) -> FieldOptionsResult:
        return await self._workflow.list_saved_field_options(
            workspace_id=workspace_id,
            credential_id=credential_id,
            field_name=field_name,
            actor_user_id=actor_user_id,
        )

    async def list_candidate_field_options(
        self,
        *,
        provider_kind: str,
        value: SecretStr,
        config: Mapping[str, JsonValue] | None,
        field_name: str,
        actor_user_id: UUID,
    ) -> FieldOptionsResult:
        return await self._workflow.list_candidate_field_options(
            provider_kind=provider_kind,
            value=value,
            config=config,
            field_name=field_name,
            actor_user_id=actor_user_id,
        )

    async def verify_candidate(
        self,
        *,
        provider_kind: str,
        value: SecretStr,
        config: Mapping[str, JsonValue] | None = None,
    ) -> CredentialVerificationResult:
        return await self._verification.verify_candidate(
            provider_kind=provider_kind,
            value=value,
            config=config,
        )

    async def list_shared(
        self, workspace_id: UUID, provider_kind: str | None = None
    ) -> list[CredentialView]:
        return await self._workflow.list_shared(workspace_id, provider_kind)

    async def create_shared(
        self,
        *,
        workspace_id: UUID,
        created_by_user_id: UUID,
        **options: Unpack[_CreateOptions],
    ) -> CredentialView:
        return await self._workflow.create(
            workspace_id=workspace_id,
            created_by_user_id=created_by_user_id,
            **options,
        )

    async def update_shared(
        self,
        *,
        workspace_id: UUID,
        credential_id: UUID,
        **options: Unpack[_UpdateOptions],
    ) -> CredentialView:
        return await self._workflow.update(workspace_id, credential_id, **options)

    async def verify_saved_shared(
        self,
        *,
        workspace_id: UUID,
        credential_id: UUID,
        config: Mapping[str, JsonValue] | None = None,
    ) -> CredentialView:
        return await self._workflow.verify_saved(workspace_id, credential_id, config)

    async def delete_shared(self, workspace_id: UUID, credential_id: UUID) -> None:
        await self._workflow.delete(workspace_id, credential_id)

    def unseal_record_with_config(
        self,
        record: EncryptedCredential,
        *,
        dependencies: Mapping[str, JsonValue] | None = None,
    ) -> tuple[SecretStr, dict[str, JsonValue]]:
        return self._records.unseal_with_config(record, dependencies=dependencies)

    def unseal_record(
        self,
        record: EncryptedCredential,
        *,
        dependencies: Mapping[str, JsonValue] | None = None,
    ) -> SecretStr:
        return self._records.unseal_record(record, dependencies=dependencies)

    def usable(self, record: EncryptedCredential) -> bool:
        return self._records.usable(record)
