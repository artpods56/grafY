"""Start an OIDC login and persist the attempt before redirecting."""

from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from secrets import token_bytes, token_urlsafe
from urllib.parse import urlencode
from uuid import UUID

from grafy_core.domain.identity import OidcLoginTransaction
from grafy_core.domain.security_audit import (
    SecurityAuditActorKind,
    SecurityAuditEvent,
    SecurityAuditOutcome,
)
from grafy_core.ports.identity import IdentityUnitOfWorkPort
from grafy_shared.config import AuthConfig

from grafy_api.features.auth.login_transactions import LoginTransactions
from grafy_api.features.auth.pkce import pkce_challenge
from grafy_api.ports.oidc import OidcPort
from grafy_api.shared.secret_digest import digest_secret


@dataclass(frozen=True, slots=True)
class StartLogin:
    auth: AuthConfig
    callback_url: str
    provider: OidcPort
    transactions: LoginTransactions
    uow_factory: Callable[[], IdentityUnitOfWorkPort]

    async def run(
        self,
        *,
        return_path: str,
        transaction_id: UUID | None = None,
    ) -> tuple[str, UUID]:
        self.transactions.require_configured()
        safe_return_path = self.transactions.validate_return_path(return_path)
        metadata = await self.provider.discover()
        state = token_urlsafe(32)
        nonce = token_urlsafe(32)
        verifier = token_urlsafe(32)
        transaction_id = transaction_id or UUID(bytes=token_bytes(16))
        now = datetime.now(UTC)
        transaction = OidcLoginTransaction(
            id=transaction_id,
            state_digest=digest_secret(state),
            nonce_digest=digest_secret(nonce),
            encrypted_pkce_verifier=self.transactions.encrypt_verifier(
                verifier,
                transaction_id,
            ),
            pkce_key_version=self.auth.oidc_auth_wrapping_key_version,
            return_path=safe_return_path,
            created_at=now,
            expires_at=now
            + timedelta(seconds=self.auth.oidc_login_transaction_ttl_seconds),
        )
        async with self.uow_factory() as uow:
            await uow.identity.add_login_transaction(transaction)
            await uow.security_audit.add(
                SecurityAuditEvent(
                    actor_kind=SecurityAuditActorKind.UNAUTHENTICATED,
                    operation="oidc.login.start",
                    outcome=SecurityAuditOutcome.SUCCESS,
                )
            )
            await uow.commit()
        authorization_params = {
            "response_type": "code",
            "client_id": self.transactions.client_id(),
            "redirect_uri": self.callback_url,
            "scope": "openid profile email",
            "state": state,
            "nonce": nonce,
            "code_challenge": pkce_challenge(verifier),
            "code_challenge_method": "S256",
        }
        return (
            f"{metadata.authorization_endpoint}?{urlencode(authorization_params)}",
            transaction_id,
        )

    async def replace(self, value: str | None) -> UUID | None:
        if value is None:
            return None
        try:
            transaction_id = UUID(value)
        except ValueError:
            return None
        async with self.uow_factory() as uow:
            if not await self.transactions.replace(uow, transaction_id):
                return None
            await uow.commit()
        return transaction_id
