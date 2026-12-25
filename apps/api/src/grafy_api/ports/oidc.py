"""The issuer operations needed by browser login."""

from dataclasses import dataclass
from typing import Protocol
from grafy_shared.config import AuthConfig


@dataclass(frozen=True, slots=True)
class ProviderMetadata:
    issuer: str
    authorization_endpoint: str
    token_endpoint: str
    jwks_uri: str


class OidcProtocolError(Exception):
    """A bounded OIDC failure safe to expose as a generic HTTP error."""

    def __init__(self, code: str, *, transaction_consumed: bool = False) -> None:
        self.code = code
        self.transaction_consumed = transaction_consumed
        super().__init__(code)


class OidcProviderUnavailableError(OidcProtocolError):
    """The provider could not be reached or read; the caller did nothing wrong."""


def require_config_value(value: str | None) -> str:
    if value is None or not value.strip():
        raise OidcProtocolError("oidc_not_configured")
    return value


class OidcPort(Protocol):
    async def discover(self) -> ProviderMetadata: ...

    async def exchange_code(
        self, *, code: str, verifier: str, nonce_digest: bytes
    ) -> dict[str, object]: ...


class OidcFactory(Protocol):
    def __call__(self, auth: AuthConfig, *, callback_url: str) -> OidcPort: ...
