"""Field-option registration, curation policy, and provider calls."""

from collections.abc import Callable, Mapping
from urllib.parse import unquote
from uuid import UUID

import httpx
from grafy_core.domain.credentials import EncryptedCredential
from grafy_core.domain.node_secrets import JsonValue
from grafy_core.providers.egress import EgressRejectedError
from grafy_core.nodes.field_options import (
    FieldOptionsContext,
    FieldOptionsResult,
    FieldOptionsStatus,
    NodeFieldOptionsProvider,
    redact_secrets,
)
from grafy_core.ports.node_secrets import ResolvedNodeSecret
from pydantic import SecretStr

from grafy_api.features.credentials.errors import CredentialValueError

MAX_CURATED_OPTIONS = 200
MAX_CURATED_OPTION_LENGTH = 512
_FIELD_OPTION_FILTERS = "field_option_filters"


class CredentialFieldOptions:
    """Own curatable-field policy and the provider call for live options."""

    def __init__(
        self,
        *,
        providers: Mapping[str, Mapping[str, tuple[str, NodeFieldOptionsProvider]]],
        http_client_factory: Callable[[], httpx.AsyncClient],
        check_verify_rate: Callable[[UUID], None],
    ) -> None:
        self._providers = providers
        self._http_client_factory = http_client_factory
        self._check_verify_rate = check_verify_rate

    def registration(
        self, provider_kind: str, field_name: str
    ) -> tuple[str, NodeFieldOptionsProvider] | None:
        return self._providers.get(provider_kind, {}).get(field_name)

    def curatable_fields(self, provider_kind: str) -> list[str]:
        return sorted(self._providers.get(provider_kind, {}))

    def field_option_filters(self, record: EncryptedCredential) -> dict[str, list[str]]:
        stored = record.preferences.get(_FIELD_OPTION_FILTERS)
        if not isinstance(stored, dict):
            return {}
        filters: dict[str, list[str]] = {}
        for name in self.curatable_fields(record.provider_kind):
            values = stored.get(name)
            if isinstance(values, list):
                filters[name] = [value for value in values if isinstance(value, str)]
        return filters

    def normalize_filters(
        self, provider_kind: str, filters: Mapping[str, list[str]]
    ) -> dict[str, list[str]]:
        supported = self._providers.get(provider_kind, {})
        normalized: dict[str, list[str]] = {}
        for name, entries in filters.items():
            if name not in supported:
                raise CredentialValueError(
                    "This provider does not support curating that field"
                )
            if len(entries) > MAX_CURATED_OPTIONS:
                raise CredentialValueError(
                    f"A curated field accepts at most {MAX_CURATED_OPTIONS} options"
                )
            unique: dict[str, None] = {}
            for entry in entries:
                value = entry.strip()
                if not value:
                    continue
                if not value.isprintable() or len(value) > MAX_CURATED_OPTION_LENGTH:
                    raise CredentialValueError("Invalid curated option")
                unique[value] = None
            normalized[name] = list(unique)
        return normalized

    def check_filter_secrets(
        self, filters: Mapping[str, list[str]], value: SecretStr
    ) -> None:
        secret = value.get_secret_value().casefold()
        for options in filters.values():
            for option in options:
                candidates = (option.casefold(), unquote(option).casefold())
                if secret in candidates or (
                    len(secret) >= 8
                    and any(secret in candidate for candidate in candidates)
                ):
                    raise CredentialValueError(
                        "Curated options cannot contain the credential value"
                    )

    def with_filters(
        self,
        previous: Mapping[str, JsonValue],
        filters: Mapping[str, list[str]],
    ) -> dict[str, JsonValue]:
        preferences = dict(previous)
        if filters:
            preferences[_FIELD_OPTION_FILTERS] = {
                name: [*values] for name, values in filters.items()
            }
        else:
            preferences.pop(_FIELD_OPTION_FILTERS, None)
        return preferences

    async def list_provider(
        self,
        *,
        provider: NodeFieldOptionsProvider,
        config: Mapping[str, JsonValue],
        secrets: Mapping[str, ResolvedNodeSecret],
        actor_user_id: UUID,
    ) -> FieldOptionsResult:
        self._check_verify_rate(actor_user_id)
        try:
            async with self._http_client_factory() as client:
                result = await provider(FieldOptionsContext(config, secrets, client))
        except EgressRejectedError:
            return FieldOptionsResult(
                status=FieldOptionsStatus.EGRESS_BLOCKED,
                message="Endpoint is blocked by deployment egress policy.",
            )
        except Exception:
            # Provider exceptions may contain a request URL or credentials.
            return FieldOptionsResult(
                status=FieldOptionsStatus.UNREACHABLE,
                message="Could not reach the provider for this field.",
            )
        return redact_secrets(
            result, (secret.value.get_secret_value() for secret in secrets.values())
        )
