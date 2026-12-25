"""Finish a browser login with a single-use provider callback."""

from collections.abc import Callable
from dataclasses import dataclass
from typing import Protocol

from grafy_core.application.identity import IdentityService
from grafy_core.domain.errors import UserDisabledError
from grafy_core.domain.identity import IdentityProvisioningResult
from grafy_core.ports.identity import IdentityUnitOfWorkPort
from grafy_shared.config import AuthConfig

from grafy_api.features.auth.contracts import IssuedSession
from grafy_api.features.auth.errors import OidcCallbackInternalError
from grafy_api.features.auth.login_transactions import LoginRejection, LoginTransactions
from grafy_api.features.auth.sessions import SessionService
from grafy_api.ports.oidc import (
    OidcProtocolError,
    OidcProviderUnavailableError,
    require_config_value,
)


class ExchangeCode(Protocol):
    async def __call__(
        self, *, code: str, verifier: str, nonce_digest: bytes
    ) -> dict[str, object]: ...


@dataclass(frozen=True, slots=True)
class CompleteLogin:
    auth: AuthConfig
    transactions: LoginTransactions
    uow_factory: Callable[[], IdentityUnitOfWorkPort]
    identity_service: IdentityService
    sessions: SessionService
    exchange_code: ExchangeCode

    async def run(
        self,
        *,
        transaction_id_value: str | None,
        state: str | None,
        code: str | None,
        error: str | None,
        current_session_cookie: str | None = None,
    ) -> tuple[IdentityProvisioningResult, IssuedSession, str]:
        self.transactions.require_configured()
        transaction_id = self.transactions.parse_transaction_id(transaction_id_value)
        # A live attempt is spent even on rejection. Commit and release the
        # row lock before talking to the provider or issuing any session.
        async with self.uow_factory() as uow:
            attempt = await self.transactions.consume_for_callback(
                uow=uow,
                transaction_id=transaction_id,
                state=state,
                code=code,
                error=error,
            )
            await uow.commit()
        if isinstance(attempt, LoginRejection):
            raise OidcProtocolError(attempt.code, transaction_consumed=True)

        try:
            try:
                claims = await self.exchange_code(
                    code=attempt.code,
                    verifier=attempt.verifier,
                    nonce_digest=attempt.nonce_digest,
                )
            except OidcProviderUnavailableError as exc:
                raise OidcProviderUnavailableError(
                    exc.code,
                    transaction_consumed=True,
                ) from exc
            except OidcProtocolError as exc:
                raise OidcProtocolError(
                    "provider_token_validation_failed",
                    transaction_consumed=True,
                ) from exc
            issuer = require_config_value(self.auth.oidc_issuer)
            subject = claims.get("sub")
            if not isinstance(subject, str) or not subject:
                raise OidcProtocolError("missing_subject", transaction_consumed=True)
            email = claims.get("email")
            email_verified = claims.get("email_verified") is True
            display_name = claims.get("name")
            if not isinstance(email, str):
                email = None
            if not isinstance(display_name, str):
                display_name = None
            try:
                provisioned = await self.identity_service.provision_oidc_identity(
                    issuer=issuer,
                    subject=subject,
                    email=email,
                    display_name=display_name,
                    email_verified=email_verified,
                )
            except UserDisabledError as exc:
                raise OidcProtocolError(
                    "identity_not_eligible",
                    transaction_consumed=True,
                ) from exc
            issued = await self.sessions.issue_session(
                provisioned.user.id,
                replacing_cookie=current_session_cookie,
                login_operation="oidc.callback.success",
            )
            return provisioned, issued, attempt.return_path
        except OidcProtocolError:
            raise
        except Exception as exc:
            raise OidcCallbackInternalError(transaction_consumed=True) from exc
