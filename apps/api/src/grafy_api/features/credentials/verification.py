"""Credential verification callbacks, response scrubbing, and rate limiting."""

from collections import deque
from collections.abc import Callable, Mapping
from uuid import UUID

import httpx
from grafy_core.providers.verification import (
    EGRESS_BLOCKED,
    UNREACHABLE,
)
from grafy_core.domain.credentials import CredentialVerificationResult
from grafy_core.domain.credentials import (
    CredentialVerificationStatus as Status,
)
from grafy_core.domain.node_secrets import JsonValue
from grafy_core.providers.egress import (
    EgressPolicy,
    EgressRejectedError,
    PinnedPublicAddressTransport,
)
from grafy_core.plugins import CredentialVerifier
from pydantic import SecretStr

from grafy_api.features.credentials.errors import (
    CredentialRateLimitError,
    CredentialValueError,
    CredentialVerificationFailedError,
)


def credential_http_client_factory(
    *,
    egress_policy: EgressPolicy | None,
    http_client_factory: Callable[[], httpx.AsyncClient] | None,
) -> Callable[[], httpx.AsyncClient]:
    return http_client_factory or (
        lambda: httpx.AsyncClient(
            transport=PinnedPublicAddressTransport(policy=egress_policy),
            timeout=httpx.Timeout(8.0),
            follow_redirects=False,
            trust_env=False,
        )
    )


class CredentialVerification:
    """Verify candidate values without owning credential persistence."""

    def __init__(
        self,
        *,
        verifiers: Mapping[str, CredentialVerifier | None],
        plaintext: Callable[[SecretStr], str],
        http_client_factory: Callable[[], httpx.AsyncClient],
        verify_limit: int,
        verify_window_seconds: float,
        clock: Callable[[], float],
    ) -> None:
        self._verifiers = verifiers
        self._plaintext = plaintext
        self._http_client_factory = http_client_factory
        self._verify_limit = verify_limit
        self._verify_window = verify_window_seconds
        self._clock = clock
        self._verify_calls: deque[tuple[float, UUID]] = deque()
        self._verify_counts: dict[UUID, int] = {}

    def check_verify_rate(self, user_id: UUID) -> None:
        now = self._clock()
        while (
            self._verify_calls and self._verify_calls[0][0] <= now - self._verify_window
        ):
            _, expired_user = self._verify_calls.popleft()
            remaining = self._verify_counts[expired_user] - 1
            if remaining:
                self._verify_counts[expired_user] = remaining
            else:
                del self._verify_counts[expired_user]
        count = self._verify_counts.get(user_id, 0)
        if count >= self._verify_limit:
            raise CredentialRateLimitError("Verification rate limit exceeded")
        self._verify_counts[user_id] = count + 1
        self._verify_calls.append((now, user_id))

    def supports_verification(self, provider_kind: str) -> bool:
        return self._verifiers.get(provider_kind) is not None

    def check_provider(self, provider_kind: str) -> None:
        if provider_kind not in self._verifiers:
            raise CredentialValueError("Unknown credential provider kind")

    async def verify_candidate(
        self,
        *,
        provider_kind: str,
        value: SecretStr,
        config: Mapping[str, JsonValue] | None = None,
    ) -> CredentialVerificationResult:
        self.check_provider(provider_kind)
        raw = self._plaintext(value)
        verifier = self._verifiers[provider_kind]
        if verifier is None:
            return CredentialVerificationResult(
                Status.UNSUPPORTED, "This provider has no verification callback."
            )
        try:
            async with self._http_client_factory() as client:
                result = await verifier(value, config or {}, client)
        except EgressRejectedError:
            return EGRESS_BLOCKED
        except Exception:
            # Provider clients may embed the request or its credentials in their exceptions.
            return UNREACHABLE

        message = result.message
        hint = result.account_hint
        if raw in message or not message.isprintable():
            message = {
                Status.VALID: "Credential verified.",
                Status.INVALID: "Provider rejected the credential.",
            }.get(result.status, "Credential verification completed.")
        if hint is not None and (raw in hint or not hint.isprintable()):
            hint = None
        return CredentialVerificationResult(result.status, message, hint)

    async def verify_for_save(
        self,
        provider_kind: str,
        value: SecretStr,
        config: Mapping[str, JsonValue],
        verify: bool,
        save_if_unverified: bool,
    ) -> CredentialVerificationResult | None:
        if not verify:
            return None
        result = await self.verify_candidate(
            provider_kind=provider_kind, value=value, config=config
        )
        failure = CredentialVerificationFailedError(result)
        if result.status != Status.VALID and not (
            failure.can_save_unverified and save_if_unverified
        ):
            raise failure
        return result
