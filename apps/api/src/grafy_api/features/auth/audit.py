"""Security-audit writes that must not take down the request they record."""

from collections.abc import Callable
from uuid import UUID

import structlog
from grafy_core.domain.errors import (
    CapabilityDeniedError,
    IdentityInvariantError,
    NotFoundError,
    UserDisabledError,
)
from grafy_core.domain.security_audit import (
    SecurityAuditActorKind,
    SecurityAuditEvent,
    SecurityAuditOutcome,
)
from grafy_core.ports.identity import IdentityUnitOfWorkPort

logger = structlog.get_logger(__name__)


def failure_audit_code(exception: Exception, default_code: str) -> str:
    """Map domain exceptions to the historical security-audit error codes."""
    if isinstance(exception, NotFoundError):
        return "not_found"
    if isinstance(exception, CapabilityDeniedError):
        return "capability_denied"
    if isinstance(exception, UserDisabledError):
        return "disabled_user"
    if isinstance(exception, IdentityInvariantError):
        return "identity_invariant"
    return default_code


def is_audited_auth_session_path(path: str) -> bool:
    """True for ``/v1/auth/*`` endpoints other than OIDC login/callback."""
    return path.startswith("/v1/auth/") and not path.endswith(
        ("/oidc/login", "/oidc/callback")
    )


def failure_audit_event(
    *,
    actor_kind: SecurityAuditActorKind,
    operation: str,
    error_code: str,
    user_id: UUID | None = None,
    credential_reference: str | None = None,
    workspace_id: UUID | None = None,
    resource_type: str | None = None,
    resource_id: str | None = None,
) -> SecurityAuditEvent:
    return SecurityAuditEvent(
        actor_kind=actor_kind,
        user_id=user_id,
        credential_reference=credential_reference,
        operation=operation,
        outcome=SecurityAuditOutcome.FAILURE,
        workspace_id=workspace_id,
        resource_type=resource_type,
        resource_id=resource_id,
        error_code=error_code,
    )


async def write_failure_audit_event(
    unit_of_work_factory: Callable[[], IdentityUnitOfWorkPort],
    event: SecurityAuditEvent,
) -> None:
    try:
        async with unit_of_work_factory() as uow:
            await uow.security_audit.add(event)
            await uow.commit()
    except Exception:
        logger.exception(
            "security_audit_write_failed",
            operation=event.operation,
            actor_id=event.user_id,
            workspace_id=event.workspace_id,
        )
