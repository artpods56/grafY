"""Translate browser requests and provider failures for authentication workflows."""

from collections.abc import Callable
from datetime import datetime
from secrets import token_bytes
from typing import NoReturn, cast
from uuid import UUID

import httpx
from authlib.jose import JoseError
from fastapi import HTTPException, Request, Response, status
from grafy_core.application.identity import IdentityService
from grafy_core.domain.errors import CredentialAuthenticationError
from grafy_core.domain.identity import (
    ActorContext,
    AuthSession,
    IdentityProvisioningResult,
    PersonalAccessToken,
    WorkspaceCapability,
    WorkspacePatPrincipal,
)
from grafy_core.domain.security_audit import SecurityAuditActorKind
from grafy_core.ports.identity import IdentityUnitOfWorkPort
from grafy_shared.config import AuthConfig

from grafy_api.features.auth.abuse import AuthAbuseControl
from grafy_api.features.auth.audit import failure_audit_event, write_failure_audit_event
from grafy_api.features.auth.complete_login import CompleteLogin
from grafy_api.features.auth.contracts import (
    OIDC_TRANSACTION_COOKIE,
    SESSION_COOKIE,
    BrowserAbuseKeys,
    IssuedSession,
)
from grafy_api.features.auth.dev_login import DevLogin
from grafy_api.features.auth.http import (
    check_cookie_request,
    clear_session_cookies,
    clear_transaction_cookie,
    request_browser_keys,
    set_session_cookies,
    set_transaction_cookie,
)
from grafy_api.features.auth.http import (
    set_browser_abuse_cookie as write_browser_abuse_cookie,
)
from grafy_api.features.auth.login_transactions import LoginTransactions
from grafy_api.features.auth.sessions import (
    SessionService,
    parse_personal_access_token,
)
from grafy_api.features.auth.sessions import (
    issue_personal_access_token as mint_personal_access_token,
)
from grafy_api.features.auth.start_login import StartLogin
from grafy_api.ports.oidc import OidcFactory, OidcProtocolError
from grafy_api.shared.secret_digest import digest_secret as hash_secret


class AuthService:
    def __init__(
        self,
        *,
        auth: AuthConfig,
        provider_factory: OidcFactory,
        public_origin: str,
        unit_of_work_factory: Callable[[], IdentityUnitOfWorkPort],
        identity_service: IdentityService,
        allowed_cors_origins: tuple[str, ...] = (),
        abuse_control: AuthAbuseControl | None = None,
    ) -> None:
        self._auth = auth
        # public_origin is AppConfig and oidc_callback_path is AuthConfig; the
        # browser redirect target is their only joint derivation, so it is resolved
        # once here rather than giving either section a copy of the other's value.
        self._oidc_callback_url = auth.resolved_callback_url(public_origin)
        self.trusted_browser_origins = frozenset((public_origin, *allowed_cors_origins))
        self._uow_factory = unit_of_work_factory
        self._identity_service = identity_service
        configured_browser_cookie_secret = auth.oidc_auth_wrapping_key
        self._browser_cookie_secret = (
            configured_browser_cookie_secret.get_secret_value().encode("utf-8")
            if configured_browser_cookie_secret is not None
            else token_bytes(32)
        )
        self.abuse = abuse_control or AuthAbuseControl(
            window_seconds=auth.auth_rate_window_seconds,
            login_start_limit=auth.auth_login_start_rate_limit,
            callback_limit=auth.auth_callback_rate_limit,
            session_failure_limit=auth.auth_session_failure_rate_limit,
            pat_creation_limit=auth.auth_pat_creation_rate_limit,
            outstanding_login_limit=auth.auth_outstanding_login_limit,
            network_outstanding_login_limit=(auth.auth_outstanding_login_network_limit),
            outstanding_login_ttl_seconds=auth.oidc_login_transaction_ttl_seconds,
        )
        self.provider = provider_factory(auth, callback_url=self._oidc_callback_url)
        self.transactions = LoginTransactions(auth)
        self._sessions = SessionService(auth, self._new_uow)
        self._start_login = StartLogin(
            auth=auth,
            callback_url=self._oidc_callback_url,
            provider=self.provider,
            transactions=self.transactions,
            uow_factory=self._new_uow,
        )
        self._complete_login = CompleteLogin(
            auth=auth,
            transactions=self.transactions,
            uow_factory=self._new_uow,
            identity_service=identity_service,
            sessions=self._sessions,
            exchange_code=self._exchange_code,
        )
        self._dev_login = DevLogin(
            auth=auth,
            identity_service=identity_service,
            transactions=self.transactions,
            sessions=self._sessions,
        )

    def _new_uow(self) -> IdentityUnitOfWorkPort:
        return self._uow_factory()

    async def _exchange_code(
        self, *, code: str, verifier: str, nonce_digest: bytes
    ) -> dict[str, object]:
        try:
            return await self.provider.exchange_code(
                code=code, verifier=verifier, nonce_digest=nonce_digest
            )
        except (httpx.HTTPError, JoseError) as exc:
            raise OidcProtocolError("provider_token_exchange_failed") from exc

    @staticmethod
    def digest_secret(value: str) -> bytes:
        return hash_secret(value)

    @property
    def pat_max_lifetime_seconds(self) -> int:
        """The configured ceiling for one personal access token's expiry."""

        return self._auth.personal_access_token_max_lifetime_seconds

    async def start_login(
        self,
        *,
        return_path: str,
        transaction_id: UUID | None = None,
    ) -> tuple[str, UUID]:
        return await self._start_login.run(
            return_path=return_path, transaction_id=transaction_id
        )

    async def callback(
        self,
        *,
        transaction_id_value: str | None,
        state: str | None,
        code: str | None,
        error: str | None,
        current_session_cookie: str | None = None,
    ) -> tuple[IdentityProvisioningResult, IssuedSession, str]:
        return await self._complete_login.run(
            transaction_id_value=transaction_id_value,
            state=state,
            code=code,
            error=error,
            current_session_cookie=current_session_cookie,
        )

    async def issue_session(
        self,
        user_id: UUID,
        *,
        replacing_cookie: str | None = None,
    ) -> IssuedSession:
        return await self._sessions.issue_session(
            user_id, replacing_cookie=replacing_cookie
        )

    @property
    def dev_login_enabled(self) -> bool:
        return self._auth.auth_dev_login

    async def dev_login(
        self,
        *,
        user_name: str,
        return_path: str,
        current_session_cookie: str | None = None,
    ) -> tuple[IssuedSession, str]:
        return await self._dev_login.run(
            user_name=user_name,
            return_path=return_path,
            current_session_cookie=current_session_cookie,
        )

    def issue_personal_access_token(
        self,
        *,
        user_id: UUID,
        workspace_id: UUID,
        label: str,
        scopes: tuple[WorkspaceCapability, ...],
        expires_at: datetime,
    ) -> tuple[PersonalAccessToken, str]:
        return mint_personal_access_token(
            user_id=user_id,
            workspace_id=workspace_id,
            label=label,
            scopes=scopes,
            expires_at=expires_at,
        )

    async def require_browser_actor(self, request: Request) -> ActorContext:
        def check_request(session: AuthSession) -> None:
            request.state.auth_session = session
            request.state.auth_actor_user_id = session.user_id
            request.state.auth_credential_reference = f"session:{session.id}"
            check_cookie_request(
                request, trusted_browser_origins=self.trusted_browser_origins
            )

        session = await self._sessions.authenticate(
            request.cookies.get(SESSION_COOKIE), check_request=check_request
        )
        if session is None:
            await self._raise_authentication_required(request)
        return ActorContext(
            user_id=session.user_id,
            credential_reference=f"session:{session.id}",
        )

    async def require_workspace_pat_principal(
        self,
        request: Request,
        authorization: str,
    ) -> WorkspacePatPrincipal:
        scheme, separator, value = authorization.partition(" ")
        if (
            not separator
            or scheme.lower() != "bearer"
            or not value
            or any(character.isspace() for character in value)
        ):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Authentication required",
                headers={"WWW-Authenticate": "Bearer"},
            )
        try:
            public_prefix, secret = parse_personal_access_token(value)
            principal = await self._identity_service.authenticate_personal_access_token(
                public_prefix=public_prefix,
                secret_digest=hash_secret(secret),
            )
        except (CredentialAuthenticationError, ValueError) as exc:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Authentication required",
                headers={"WWW-Authenticate": "Bearer"},
            ) from exc
        request.state.auth_actor_user_id = principal.actor.user_id
        request.state.auth_credential_reference = principal.actor.credential_reference
        return principal

    async def current_session(self, request: Request) -> AuthSession:
        session = getattr(request.state, "auth_session", None)
        if not isinstance(session, AuthSession):
            await self.require_browser_actor(request)
            session = request.state.auth_session
        return cast(AuthSession, session)

    async def logout(self, request: Request) -> None:
        await self._sessions.logout(await self.current_session(request))

    async def audit_unauthenticated_failure(
        self,
        *,
        operation: str,
        error_code: str,
        workspace_id: UUID | None = None,
        resource_type: str | None = None,
        resource_id: str | None = None,
    ) -> None:
        await write_failure_audit_event(
            self._uow_factory,
            failure_audit_event(
                actor_kind=SecurityAuditActorKind.UNAUTHENTICATED,
                operation=operation,
                error_code=error_code,
                workspace_id=workspace_id,
                resource_type=resource_type,
                resource_id=resource_id,
            ),
        )

    async def audit_authenticated_failure(
        self,
        *,
        user_id: UUID,
        credential_reference: str,
        operation: str,
        error_code: str,
        workspace_id: UUID | None = None,
        resource_type: str | None = None,
        resource_id: str | None = None,
    ) -> None:
        await write_failure_audit_event(
            self._uow_factory,
            failure_audit_event(
                actor_kind=SecurityAuditActorKind.AUTHENTICATED,
                operation=operation,
                error_code=error_code,
                user_id=user_id,
                credential_reference=credential_reference,
                workspace_id=workspace_id,
                resource_type=resource_type,
                resource_id=resource_id,
            ),
        )

    async def audit_request_failure(
        self,
        request: Request,
        *,
        operation: str,
        error_code: str,
        workspace_id: UUID | None = None,
        resource_type: str | None = None,
        resource_id: str | None = None,
    ) -> None:
        user_id = getattr(request.state, "auth_actor_user_id", None)
        credential_reference = getattr(request.state, "auth_credential_reference", None)
        if isinstance(user_id, UUID) and isinstance(credential_reference, str):
            await self.audit_authenticated_failure(
                user_id=user_id,
                credential_reference=credential_reference,
                operation=operation,
                error_code=error_code,
                workspace_id=workspace_id,
                resource_type=resource_type,
                resource_id=resource_id,
            )
            return
        await self.audit_unauthenticated_failure(
            operation=operation,
            error_code=error_code,
            workspace_id=workspace_id,
            resource_type=resource_type,
            resource_id=resource_id,
        )

    async def list_sessions(self, *, actor: ActorContext) -> list[AuthSession]:
        return await self._sessions.list_sessions(actor=actor)

    async def revoke_session(
        self,
        *,
        actor: ActorContext,
        session_id: UUID,
    ) -> AuthSession:
        return await self._sessions.revoke_session(actor=actor, session_id=session_id)

    def set_session_cookies(self, response: Response, issued: IssuedSession) -> None:
        set_session_cookies(
            response,
            issued,
            max_age=self._auth.auth_session_absolute_seconds,
            secure=self._auth.auth_cookie_secure,
        )

    def clear_session_cookies(self, response: Response) -> None:
        clear_session_cookies(response)

    def clear_transaction_cookie(self, response: Response) -> None:
        clear_transaction_cookie(response)

    def set_transaction_cookie(self, response: Response, transaction_id: str) -> None:
        set_transaction_cookie(
            response,
            transaction_id,
            max_age=self._auth.oidc_login_transaction_ttl_seconds,
            secure=self._auth.auth_cookie_secure,
        )

    async def cleanup_expired(
        self, *, now: datetime | None = None
    ) -> tuple[int, int, int]:
        return await self._sessions.cleanup_expired(now=now)

    def browser_abuse_keys(self, request: Request) -> BrowserAbuseKeys:
        return request_browser_keys(request, secret=self._browser_cookie_secret)

    def set_browser_abuse_cookie(self, response: Response, browser_key: str) -> None:
        write_browser_abuse_cookie(
            response,
            browser_key,
            secret=self._browser_cookie_secret,
            secure=self._auth.auth_cookie_secure,
        )

    async def replace_login_transaction(self, value: str | None) -> UUID | None:
        return await self._start_login.replace(value)

    async def release_login(self, transaction_id_value: str | None) -> None:
        if transaction_id_value is None:
            return
        try:
            transaction_id = UUID(transaction_id_value)
        except ValueError:
            return
        await self.abuse.release_login(transaction_id)

    async def cleanup_malformed_callback(self, request: Request) -> bool:
        """Consume pending login state and return whether callback limits allow it."""

        abuse_keys = self.browser_abuse_keys(request)
        allowed = await self.abuse.allow_callback(
            abuse_keys.browser_key,
            abuse_keys.network_key,
        )
        consumed_transaction_id = await self.replace_login_transaction(
            request.cookies.get(OIDC_TRANSACTION_COOKIE)
        )
        if consumed_transaction_id is not None:
            await self.release_login(str(consumed_transaction_id))
        return allowed

    async def _raise_authentication_required(self, request: Request) -> NoReturn:
        if not await self.abuse.allow_session_failure(
            self.browser_abuse_keys(request).browser_key
        ):
            raise HTTPException(
                status_code=429, detail="Too many authentication attempts"
            )
        raise HTTPException(status_code=401, detail="Authentication required")
