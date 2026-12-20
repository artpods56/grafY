"""Sealing, opening, and endpoint binding for credential records."""

import json
import os
from collections.abc import Mapping
from typing import cast
from uuid import UUID

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from grafy_core.providers.verification import verification_endpoint
from grafy_core.domain.credentials import EncryptedCredential
from grafy_core.domain.node_secrets import JsonValue, canonical_node_secret_dependencies
from grafy_core.ports.node_secrets import NodeSecretUnavailableError
from pydantic import SecretStr

from grafy_api.shared.credential_keys import (
    MAX_SEALED_CREDENTIAL_BYTES,
    CredentialKeyConfigurationError,
    resolve_credential_encryption_key,
)

from grafy_api.features.credentials.errors import CredentialValueError


class CredentialRecordCodec:
    """Apply the credential record's cryptographic and config contract."""

    def __init__(
        self,
        *,
        encryption_key: SecretStr | None,
        dependencies: Mapping[str, set[str]],
    ) -> None:
        self._encryption_key = encryption_key
        self._dependencies = dependencies

    def key(self) -> tuple[bytes, str]:
        return resolve_credential_encryption_key(self._encryption_key)

    def plaintext(self, value: SecretStr) -> str:
        raw = value.get_secret_value()
        try:
            size = len(raw.encode("utf-8"))
        except UnicodeEncodeError:
            raise CredentialValueError("Credential value is not valid UTF-8") from None
        if not raw.strip() or size > MAX_SEALED_CREDENTIAL_BYTES:
            raise CredentialValueError(
                "Credential value must contain 1 to 65536 UTF-8 bytes"
            )
        return raw

    def hint(self, raw: str) -> str | None:
        return f"••••{raw[-4:]}" if len(raw) >= 8 else None

    def aad(
        self,
        credential_id: UUID,
        workspace_id: UUID,
        provider_kind: str,
    ) -> bytes:
        return canonical_node_secret_dependencies(
            {
                "version": 1,
                "id": str(credential_id),
                "scope": "shared",
                "owner_user_id": None,
                "workspace_id": str(workspace_id),
                "provider_kind": provider_kind,
            }
        )

    def record_aad(self, record: EncryptedCredential) -> bytes:
        return self.aad(
            record.id,
            record.workspace_id,
            record.provider_kind,
        )

    def bound_fields(self, provider_kind: str) -> set[str]:
        fields = set(self._dependencies.get(provider_kind, ()))
        if provider_kind == "openai_compatible":
            fields.add("base_url")
        return fields

    def bound_config(
        self, provider_kind: str, config: Mapping[str, JsonValue]
    ) -> dict[str, JsonValue]:
        # Authorize the endpoint at vault write time. Graph editors can select a
        # shared key but must never be able to change where a bearer key is sent.
        bound: dict[str, JsonValue] = {}
        for field_name in sorted(self.bound_fields(provider_kind)):
            value = config.get(field_name)
            if (
                field_name == "base_url"
                and value is None
                and provider_kind == "openai_compatible"
            ):
                value = "https://api.openai.com/v1"
            if field_name.endswith("_url"):
                try:
                    value = verification_endpoint(value)
                except ValueError:
                    raise CredentialValueError(
                        f"Provide a valid {field_name} for this credential"
                    ) from None
            bound[field_name] = value
        return bound

    def seal(
        self, key: bytes, aad: bytes, raw: str, config: Mapping[str, JsonValue]
    ) -> tuple[bytes, bytes]:
        nonce = os.urandom(12)
        payload = canonical_node_secret_dependencies(
            {"value": raw, "config": dict(config)}
        )
        return nonce, AESGCM(key).encrypt(nonce, payload, aad)

    def unseal(
        self, record: EncryptedCredential
    ) -> tuple[SecretStr, dict[str, JsonValue]]:
        try:
            key, key_id = self.key()
            if record.key_id != key_id or record.aad_version != 1:
                raise ValueError("Wrong key or AAD version")
            raw = AESGCM(key).decrypt(
                record.nonce, record.ciphertext, self.record_aad(record)
            )
            payload = json.loads(raw)
            return SecretStr(payload["value"]), cast(
                dict[str, JsonValue], payload["config"]
            )
        except (
            CredentialKeyConfigurationError,
            InvalidTag,
            ValueError,
            KeyError,
            TypeError,
        ):
            raise NodeSecretUnavailableError(
                "Saved credential cannot be decrypted by this server"
            ) from None

    def unseal_with_config(
        self,
        record: EncryptedCredential,
        *,
        dependencies: Mapping[str, JsonValue] | None = None,
    ) -> tuple[SecretStr, dict[str, JsonValue]]:
        value, saved_config = self.unseal(record)
        if dependencies is not None and self._dependencies.get(record.provider_kind):
            try:
                matches = (
                    self.bound_config(record.provider_kind, dependencies)
                    == saved_config
                )
            except CredentialValueError:
                matches = False
            if not matches:
                raise NodeSecretUnavailableError(
                    "Saved credential does not match the node endpoint"
                )
        return value, saved_config

    def unseal_record(
        self,
        record: EncryptedCredential,
        *,
        dependencies: Mapping[str, JsonValue] | None = None,
    ) -> SecretStr:
        value, _ = self.unseal_with_config(record, dependencies=dependencies)
        return value

    def usable(self, record: EncryptedCredential) -> bool:
        try:
            _, key_id = self.key()
        except CredentialKeyConfigurationError:
            return False
        return record.key_id == key_id

    def saved_base_url(self, record: EncryptedCredential) -> str | None:
        if not self.usable(record):
            return None
        try:
            _, saved_config = self.unseal(record)
        except NodeSecretUnavailableError:
            return None
        base_url = saved_config.get("base_url")
        return base_url if isinstance(base_url, str) else None
