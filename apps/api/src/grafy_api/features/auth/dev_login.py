"""Sign a local development identity into a normal browser session."""

import re
from dataclasses import dataclass

from grafy_core.application.identity import IdentityService
from grafy_core.domain.errors import UserDisabledError
from grafy_shared.config import AuthConfig

from grafy_api.features.auth.contracts import IssuedSession
from grafy_api.features.auth.login_transactions import LoginTransactions
from grafy_api.features.auth.sessions import SessionService
from grafy_api.ports.oidc import OidcProtocolError

# Dev login identities live under their own issuer, so they never merge with an
# account from the real provider.
DEV_LOGIN_ISSUER = "grafy-dev"
DEV_LOGIN_EMAIL_DOMAIN = "grafy.local"
DEV_LOGIN_DEFAULT_USER = "dev"
_DEV_LOGIN_USER_NAME = re.compile(r"[a-z0-9][a-z0-9-]{0,31}")


@dataclass(frozen=True, slots=True)
class DevLogin:
    auth: AuthConfig
    identity_service: IdentityService
    transactions: LoginTransactions
    sessions: SessionService

    async def run(
        self,
        *,
        user_name: str,
        return_path: str,
        current_session_cookie: str | None = None,
    ) -> tuple[IssuedSession, str]:
        """Sign in a local dev user without the OIDC provider.

        The user is an ordinary OIDC identity under the ``grafy-dev`` issuer, so
        Workspace membership, capabilities, CSRF and origin checks all run as they
        do for a provider login. Only who vouches for the identity differs.
        """

        if not self.auth.auth_dev_login:
            raise OidcProtocolError("dev_login_disabled")
        if _DEV_LOGIN_USER_NAME.fullmatch(user_name) is None:
            raise OidcProtocolError("invalid_dev_login_user")
        safe_return_path = self.transactions.validate_return_path(return_path)
        try:
            provisioned = await self.identity_service.provision_oidc_identity(
                issuer=DEV_LOGIN_ISSUER,
                subject=user_name,
                email=f"{user_name}@{DEV_LOGIN_EMAIL_DOMAIN}",
                display_name=user_name,
                email_verified=True,
            )
        except UserDisabledError as exc:
            raise OidcProtocolError("identity_not_eligible") from exc
        issued = await self.sessions.issue_session(
            provisioned.user.id,
            replacing_cookie=current_session_cookie,
            login_operation="dev.login.success",
        )
        return issued, safe_return_path
