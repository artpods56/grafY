"""Browser and bearer operations used by cross-feature FastAPI dependencies."""

from datetime import datetime
from typing import Protocol
from uuid import UUID

from fastapi import Request, Response
from grafy_core.domain.identity import (
    ActorContext,
    PersonalAccessToken,
    WorkspaceCapability,
    WorkspacePatPrincipal,
)

from grafy_api.features.auth.contracts import BrowserAbuseKeys, IssuedSession


class RequestLimits(Protocol):
    async def allow_login_start(
        self,
        browser_key: str,
        network_key: str | None = None,
    ) -> bool: ...

    async def allow_pat_creation(self, user_key: str) -> bool: ...


class AuthBoundary(Protocol):
    @property
    def abuse(self) -> RequestLimits: ...

    @property
    def trusted_browser_origins(self) -> frozenset[str]: ...

    @property
    def pat_max_lifetime_seconds(self) -> int: ...

    async def issue_session(
        self, user_id: UUID, *, replacing_cookie: str | None = None
    ) -> IssuedSession: ...

    def issue_personal_access_token(
        self,
        *,
        user_id: UUID,
        workspace_id: UUID,
        label: str,
        scopes: tuple[WorkspaceCapability, ...],
        expires_at: datetime,
    ) -> tuple[PersonalAccessToken, str]: ...

    async def require_browser_actor(self, request: Request) -> ActorContext: ...

    async def require_workspace_pat_principal(
        self, request: Request, authorization: str
    ) -> WorkspacePatPrincipal: ...

    async def audit_unauthenticated_failure(
        self,
        *,
        operation: str,
        error_code: str,
        workspace_id: UUID | None = None,
        resource_type: str | None = None,
        resource_id: str | None = None,
    ) -> None: ...

    async def audit_request_failure(
        self,
        request: Request,
        *,
        operation: str,
        error_code: str,
        workspace_id: UUID | None = None,
        resource_type: str | None = None,
        resource_id: str | None = None,
    ) -> None: ...

    def clear_transaction_cookie(self, response: Response) -> None: ...

    async def cleanup_expired(
        self, *, now: datetime | None = None
    ) -> tuple[int, int, int]: ...

    def browser_abuse_keys(self, request: Request) -> BrowserAbuseKeys: ...

    def set_browser_abuse_cookie(
        self, response: Response, browser_key: str
    ) -> None: ...

    async def cleanup_malformed_callback(self, request: Request) -> bool: ...
