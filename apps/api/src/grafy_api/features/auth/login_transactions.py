"""Single-use OIDC login transactions and their encrypted PKCE verifiers."""

import hashlib
import hmac
from dataclasses import dataclass, field
from datetime import UTC, datetime
from secrets import token_bytes
from urllib.parse import urlsplit
from uuid import UUID

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import ChaCha20Poly1305
from grafy_core.domain.identity import OidcLoginTransaction
from grafy_core.ports.identity import IdentityUnitOfWorkPort
from grafy_shared.config import AuthConfig

from grafy_api.features.auth.errors import require_oidc_configuration
from grafy_api.ports.oidc import OidcProtocolError, require_config_value
from grafy_api.shared.secret_digest import digest_secret


@dataclass(frozen=True, slots=True)
class LoginProof:
    code: str = field(repr=False)
    verifier: str = field(repr=False)
    nonce_digest: bytes = field(repr=False)
    return_path: str = field(repr=False)


@dataclass(frozen=True, slots=True)
class LoginRejection:
    code: str


class LoginTransactions:
    """Lock, validate, and consume the server record for one login attempt."""

    def __init__(self, auth: AuthConfig) -> None:
        self._auth = auth

    def require_configured(self) -> None:
        require_oidc_configuration(self._auth.oidc_is_configured)

    def validate_return_path(self, value: str) -> str:
        parsed = urlsplit(value)
        if (
            not value.startswith("/")
            or value.startswith("//")
            or parsed.scheme
            or parsed.netloc
            or "\x00" in value
            or "\\" in value
        ):
            raise OidcProtocolError("invalid_return_path")
        return value

    def parse_transaction_id(self, value: str | None) -> UUID:
        if value is None:
            raise OidcProtocolError("missing_login_transaction")
        try:
            return UUID(value)
        except ValueError as exc:
            raise OidcProtocolError("invalid_login_transaction") from exc

    def encrypt_verifier(self, verifier: str, transaction_id: UUID) -> bytes:
        nonce = token_bytes(12)
        ciphertext = ChaCha20Poly1305(self.wrapping_key()).encrypt(
            nonce,
            verifier.encode("ascii"),
            transaction_id.bytes,
        )
        return nonce + ciphertext

    def decrypt_verifier(self, transaction: OidcLoginTransaction) -> str:
        if transaction.pkce_key_version != self._auth.oidc_auth_wrapping_key_version:
            raise OidcProtocolError("unsupported_key_version")
        encrypted = transaction.encrypted_pkce_verifier
        try:
            plaintext = ChaCha20Poly1305(self.wrapping_key()).decrypt(
                encrypted[:12],
                encrypted[12:],
                transaction.id.bytes,
            )
            return plaintext.decode("ascii")
        except (InvalidTag, ValueError, UnicodeDecodeError) as exc:
            raise OidcProtocolError("invalid_pkce_verifier") from exc

    def wrapping_key(self) -> bytes:
        self.require_configured()
        configured_key = self._auth.oidc_auth_wrapping_key
        if configured_key is None:
            raise OidcProtocolError("oidc_not_configured")
        return hashlib.sha256(configured_key.get_secret_value().encode()).digest()

    def client_id(self) -> str:
        return require_config_value(self._auth.oidc_client_id)

    async def consume_for_callback(
        self,
        *,
        uow: IdentityUnitOfWorkPort,
        transaction_id: UUID,
        state: str | None,
        code: str | None,
        error: str | None,
    ) -> LoginProof | LoginRejection:
        """Return a rejection for a live attempt so its owner can commit it.

        Unknown and replayed transactions are never consumed again. Their
        exceptions leave any existing abuse reservation alone.
        """
        transaction = await self._consume(uow, transaction_id)
        if error is not None or code is None or state is None:
            if transaction is None:
                raise OidcProtocolError("provider_callback_failed")
            if state is not None and not hmac.compare_digest(
                transaction.state_digest, digest_secret(state)
            ):
                return LoginRejection("invalid_state")
            return LoginRejection("provider_callback_failed")
        if transaction is None:
            raise OidcProtocolError("invalid_login_transaction")
        if transaction.expires_at <= datetime.now(UTC):
            return LoginRejection("expired_login_transaction")
        if not hmac.compare_digest(transaction.state_digest, digest_secret(state)):
            return LoginRejection("invalid_state")
        try:
            verifier = self.decrypt_verifier(transaction)
        except OidcProtocolError:
            return LoginRejection("invalid_pkce_verifier")
        return LoginProof(
            code=code,
            verifier=verifier,
            nonce_digest=transaction.nonce_digest,
            return_path=transaction.return_path,
        )

    async def replace(self, uow: IdentityUnitOfWorkPort, transaction_id: UUID) -> bool:
        return await self._consume(uow, transaction_id) is not None

    async def _consume(
        self, uow: IdentityUnitOfWorkPort, transaction_id: UUID
    ) -> OidcLoginTransaction | None:
        transaction = await uow.identity.lock_login_transaction(transaction_id)
        if transaction is None or transaction.is_consumed:
            return None
        transaction.consume()
        return transaction
