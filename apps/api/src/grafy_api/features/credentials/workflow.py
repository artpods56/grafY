"""Transport-free credential persistence and field-option workflows."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime
from typing import TYPE_CHECKING
from uuid import UUID, uuid4

from grafy_core.domain.credentials import (
    CredentialVerificationStatus as Status,
)
from grafy_core.domain.credentials import (
    EncryptedCredential,
)
from grafy_core.domain.errors import NotFoundError
from grafy_core.domain.node_secrets import JsonValue
from grafy_core.ports.node_secrets import (
    NodeSecretUnitOfWorkPort,
    ResolvedNodeSecret,
)
from pydantic import SecretStr

from grafy_api.features.credentials.errors import (
    CredentialChangedError,
    CredentialValueError,
)

if TYPE_CHECKING:
    from grafy_core.nodes.field_options import FieldOptionsResult

    from grafy_api.features.credentials.field_options import CredentialFieldOptions
    from grafy_api.features.credentials.records import CredentialRecordCodec
    from grafy_api.features.credentials.verification import CredentialVerification


@dataclass(frozen=True, slots=True)
class CredentialView:
    id: UUID
    provider_kind: str
    label: str
    key_hint: str | None
    usable: bool
    supports_verification: bool
    verification_status: Status
    verification_message: str | None
    verification_hint: str | None
    verified_at: datetime | None
    created_at: datetime
    updated_at: datetime
    base_url: str | None = None
    curatable_fields: list[str] = field(default_factory=list)
    field_option_filters: dict[str, list[str]] = field(default_factory=dict)


class CredentialWorkflow:
    """Coordinate credential records without owning provider transport."""

    def __init__(
        self,
        *,
        unit_of_work_factory: Callable[[], NodeSecretUnitOfWorkPort],
        records: CredentialRecordCodec,
        verification: CredentialVerification,
        field_options: CredentialFieldOptions,
    ) -> None:
        self._uow_factory = unit_of_work_factory
        self._records = records
        self._verification = verification
        self._field_options = field_options

    async def list_saved_field_options(
        self,
        *,
        workspace_id: UUID,
        credential_id: UUID,
        field_name: str,
        actor_user_id: UUID,
    ) -> FieldOptionsResult:
        async with self._uow_factory() as uow:
            record = await self._owned(uow, workspace_id, credential_id)
        registration = self._field_options.registration(
            record.provider_kind, field_name
        )
        if registration is None:
            raise NotFoundError("Curatable field for credential", str(credential_id))
        secret_name, provider = registration
        value, config = self._records.unseal(record)
        return await self._field_options.list_provider(
            provider=provider,
            config=config,
            secrets={secret_name: ResolvedNodeSecret(value, config)},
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
        self._verification.check_provider(provider_kind)
        registration = self._field_options.registration(provider_kind, field_name)
        if registration is None:
            raise CredentialValueError(
                f"Provider {provider_kind!r} has no curatable {field_name!r} field"
            )
        secret_name, provider = registration
        bound_config = self._records.bound_config(provider_kind, config or {})
        plaintext = SecretStr(self._records.plaintext(value))
        return await self._field_options.list_provider(
            provider=provider,
            config=bound_config,
            secrets={secret_name: ResolvedNodeSecret(plaintext, bound_config)},
            actor_user_id=actor_user_id,
        )

    async def list_shared(
        self, workspace_id: UUID, provider_kind: str | None = None
    ) -> list[CredentialView]:
        async with self._uow_factory() as uow:
            return [
                self._view(row)
                for row in await uow.credentials.list_shared(
                    workspace_id, provider_kind
                )
            ]

    async def create(
        self,
        *,
        workspace_id: UUID,
        created_by_user_id: UUID,
        provider_kind: str,
        label: str,
        value: SecretStr,
        verify: bool = True,
        save_if_unverified: bool = False,
        verify_config: Mapping[str, JsonValue] | None = None,
        field_option_filters: Mapping[str, list[str]] | None = None,
    ) -> CredentialView:
        self._verification.check_provider(provider_kind)
        label = self._label(label)
        raw = self._records.plaintext(value)
        config = self._records.bound_config(provider_kind, verify_config or {})
        filters = self._field_options.normalize_filters(
            provider_kind, field_option_filters or {}
        )
        self._field_options.check_filter_secrets(filters, value)
        key, key_id = self._records.key()
        result = await self._verification.verify_for_save(
            provider_kind, value, config, verify, save_if_unverified
        )
        now = datetime.now(UTC)
        credential_id = uuid4()
        aad = self._records.aad(credential_id, workspace_id, provider_kind)
        nonce, ciphertext = self._records.seal(key, aad, raw, config)
        record = EncryptedCredential(
            id=credential_id,
            workspace_id=workspace_id,
            provider_kind=provider_kind,
            label=label,
            key_hint=self._records.hint(raw),
            key_id=key_id,
            aad_version=1,
            nonce=nonce,
            ciphertext=ciphertext,
            verification_status=result.status if result else Status.UNVERIFIED,
            verification_message=result.message if result else None,
            verification_hint=result.account_hint if result else None,
            verified_at=now if result else None,
            created_by_user_id=created_by_user_id,
            created_at=now,
            updated_at=now,
            preferences=self._field_options.with_filters({}, filters),
        )
        async with self._uow_factory() as uow:
            await uow.credentials.insert(record)
            await uow.commit()
        return self._view(record)

    async def update(
        self,
        owner_id: UUID,
        credential_id: UUID,
        *,
        label: str | None = None,
        value: SecretStr | None = None,
        verify: bool = True,
        save_if_unverified: bool = False,
        verify_config: Mapping[str, JsonValue] | None = None,
        field_option_filters: Mapping[str, list[str]] | None = None,
    ) -> CredentialView:
        async with self._uow_factory() as uow:
            record = await self._owned(uow, owner_id, credential_id)
        renamed = self._label(label) if label is not None else record.label
        updated = replace(record, label=renamed)
        if field_option_filters is not None:
            filters = self._field_options.normalize_filters(
                record.provider_kind, field_option_filters
            )
            if filters and value is None:
                stored_value, _ = self._records.unseal(record)
                self._field_options.check_filter_secrets(filters, stored_value)
            updated = replace(
                updated,
                preferences=self._field_options.with_filters(
                    record.preferences, filters
                ),
            )
        if value is not None:
            raw = self._records.plaintext(value)
            self._field_options.check_filter_secrets(
                self._field_options.field_option_filters(updated), value
            )
            key, key_id = self._records.key()
            config = verify_config
            if config is None and self._records.usable(record):
                _, config = self._records.unseal(record)
            bound_config = self._records.bound_config(
                record.provider_kind, config or {}
            )
            result = await self._verification.verify_for_save(
                record.provider_kind,
                value,
                bound_config,
                verify,
                save_if_unverified,
            )
            nonce, ciphertext = self._records.seal(
                key, self._records.record_aad(record), raw, bound_config
            )
            updated = replace(
                updated,
                key_id=key_id,
                key_hint=self._records.hint(raw),
                nonce=nonce,
                ciphertext=ciphertext,
                verification_status=result.status if result else Status.UNVERIFIED,
                verification_message=result.message if result else None,
                verification_hint=result.account_hint if result else None,
                verified_at=datetime.now(UTC) if result else None,
            )
        return await self._save_update(record, updated)

    async def verify_saved(
        self,
        owner_id: UUID,
        credential_id: UUID,
        config: Mapping[str, JsonValue] | None,
    ) -> CredentialView:
        async with self._uow_factory() as uow:
            record = await self._owned(uow, owner_id, credential_id)
        value, saved_config = self._records.unseal(record)
        if (
            config
            and self._records.bound_config(record.provider_kind, config) != saved_config
        ):
            raise CredentialValueError(
                "Verification settings must match the saved credential"
            )
        result = await self._verification.verify_candidate(
            provider_kind=record.provider_kind, value=value, config=saved_config
        )
        return await self._save_update(
            record,
            replace(
                record,
                verification_status=result.status,
                verification_message=result.message,
                verification_hint=result.account_hint,
                verified_at=datetime.now(UTC),
            ),
        )

    async def delete(self, owner_id: UUID, credential_id: UUID) -> None:
        async with self._uow_factory() as uow:
            await self._owned(uow, owner_id, credential_id)
            await uow.credentials.delete(credential_id)
            await uow.commit()

    async def _save_update(
        self, previous: EncryptedCredential, updated: EncryptedCredential
    ) -> CredentialView:
        updated = replace(updated, updated_at=datetime.now(UTC))
        async with self._uow_factory() as uow:
            if not await uow.credentials.update(
                updated, expected_updated_at=previous.updated_at
            ):
                raise CredentialChangedError(
                    "Credential changed. Reload it and try again."
                )
            await uow.commit()
        return self._view(updated)

    @staticmethod
    async def _owned(
        uow: NodeSecretUnitOfWorkPort,
        owner_id: UUID,
        credential_id: UUID,
    ) -> EncryptedCredential:
        row = await uow.credentials.get_by_id(credential_id)
        if row is not None and row.workspace_id == owner_id:
            return row
        raise NotFoundError("Credential", str(credential_id))

    @staticmethod
    def _label(value: str) -> str:
        label = value.strip()
        if not label or len(label) > 160:
            raise CredentialValueError(
                "Credential label must contain 1 to 160 characters"
            )
        return label

    def _view(self, record: EncryptedCredential) -> CredentialView:
        return CredentialView(
            id=record.id,
            provider_kind=record.provider_kind,
            label=record.label,
            key_hint=record.key_hint,
            usable=self._records.usable(record),
            supports_verification=self._verification.supports_verification(
                record.provider_kind
            ),
            verification_status=record.verification_status,
            verification_message=record.verification_message,
            verification_hint=record.verification_hint,
            verified_at=record.verified_at,
            created_at=record.created_at,
            updated_at=record.updated_at,
            base_url=self._records.saved_base_url(record),
            curatable_fields=self._field_options.curatable_fields(record.provider_kind),
            field_option_filters=self._field_options.field_option_filters(record),
        )
