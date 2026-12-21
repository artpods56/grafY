"""Endpoint-level audit metadata read directly from the matched FastAPI route.

Metadata lives on the endpoint function itself rather than in a FastAPI dependency so
malformed request bodies (which fail before dependencies execute) are still audited.
"""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Protocol

from fastapi import Request

_AUDIT_ATTR = "__grafy_audit__"


@dataclass(frozen=True, slots=True)
class AuditTarget:
    operation: str
    resource_type: str | None = None
    resource_path_param: str | None = None


def audited[F: Callable[..., object]](
    operation: str,
    *,
    resource_type: str | None = None,
    resource_path_param: str | None = None,
) -> Callable[[F], F]:
    """Attach security-audit metadata to a route endpoint function."""

    target = AuditTarget(
        operation=operation,
        resource_type=resource_type,
        resource_path_param=resource_path_param,
    )

    def mark(endpoint: F) -> F:
        setattr(endpoint, _AUDIT_ATTR, target)
        return endpoint

    return mark


def audit_target_of(request: Request) -> AuditTarget | None:
    """Return the declared audit metadata for the request's matched route."""

    route = request.scope.get("route")
    endpoint = getattr(route, "endpoint", None)
    target = getattr(endpoint, _AUDIT_ATTR, None)
    if isinstance(target, AuditTarget):
        return target
    return None


class FailureAuditHook(Protocol):
    def __call__(
        self,
        request: Request,
        exception: Exception,
        *,
        status_code: int,
        error_code: str,
    ) -> Awaitable[None]: ...


__all__ = [
    "AuditTarget",
    "FailureAuditHook",
    "audit_target_of",
    "audited",
]
