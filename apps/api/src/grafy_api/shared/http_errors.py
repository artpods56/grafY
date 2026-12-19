"""Global HTTP error transport and request logging."""

import time
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
from types import MappingProxyType
from typing import TypeVar
from uuid import UUID, uuid4

import structlog
from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response
from fastapi.utils import is_body_allowed_for_status_code
from starlette.routing import BaseRoute

from grafy_api.shared.app_state import get_identity
from grafy_api.shared.failures import (
    HTTP_CAPACITY_SPEC,
    REQUEST_VALIDATION_SPEC,
    failure_from_exception,
    failure_payload,
    failure_status,
)
from grafy_core.domain.errors import (
    CapabilityDeniedError,
    Failure,
    FailureKind,
    FailureSpec,
    GrafyCoreError,
    IdentityInvariantError,
    NotFoundError,
    UserDisabledError,
)

# Keep the established logger name so moving the module does not change log routing.
logger = structlog.get_logger("grafy_api.http_errors")

ErrorT = TypeVar("ErrorT", bound=Exception)


def _http_failure(
    exception: Exception,
    *,
    spec: FailureSpec,
    operation: str = "http.request.handle",
) -> Failure:
    failure = failure_from_exception(exception, spec=spec)
    log = logger.bind(
        error_id=str(failure.error_id), code=spec.code, operation=operation
    )
    if spec.kind in {FailureKind.INTERNAL, FailureKind.UNAVAILABLE}:
        log.error(
            "http_request_failed",
            exc_info=(type(exception), exception, exception.__traceback__),
        )
    else:
        log.info("http_request_rejected", detail=failure.message)
    return failure


def _failure_response(failure: Failure, *, status_code: int) -> JSONResponse:
    return JSONResponse(
        status_code=status_code,
        content=failure_payload(failure),
    )


@dataclass(frozen=True)
class WorkspaceFailureRoute:
    operation: str
    resource_type: str | None = None
    resource_path_param: str | None = None


# This fixed lookup table is immutable; feature exception handlers are registered
# directly rather than collected in a mutable global registry.
_WORKSPACE_FAILURE_ROUTES: Mapping[str, WorkspaceFailureRoute] = MappingProxyType(
    {
        "list_workspaces": WorkspaceFailureRoute(
            operation="workspace.list",
            resource_type="workspace",
        ),
        "create_workspace": WorkspaceFailureRoute(
            operation="workspace.create",
            resource_type="workspace",
        ),
        "list_members": WorkspaceFailureRoute(
            operation="workspace.membership.list",
            resource_type="workspace_membership",
        ),
        "resolve_invitation_candidate": WorkspaceFailureRoute(
            operation="workspace.invitation.candidate.resolve",
            resource_type="user",
        ),
        "create_workspace_invitation": WorkspaceFailureRoute(
            operation="workspace.invitation.create",
            resource_type="workspace_invitation",
        ),
        "list_workspace_invitations": WorkspaceFailureRoute(
            operation="workspace.invitation.list",
            resource_type="workspace_invitation",
        ),
        "cancel_workspace_invitation": WorkspaceFailureRoute(
            operation="workspace.invitation.cancel",
            resource_type="workspace_invitation",
            resource_path_param="invitation_id",
        ),
        "change_member_role": WorkspaceFailureRoute(
            operation="workspace.membership.role_change",
            resource_type="user",
            resource_path_param="user_id",
        ),
        "remove_member": WorkspaceFailureRoute(
            operation="workspace.membership.remove",
            resource_type="user",
            resource_path_param="user_id",
        ),
        "list_personal_access_tokens": WorkspaceFailureRoute(
            operation="credential.pat.list",
            resource_type="personal_access_token",
        ),
        "create_personal_access_token": WorkspaceFailureRoute(
            operation="credential.pat.create",
            resource_type="personal_access_token",
        ),
        "revoke_personal_access_token": WorkspaceFailureRoute(
            operation="credential.pat.revoke",
            resource_type="personal_access_token",
            resource_path_param="token_id",
        ),
        "list_project_folders": WorkspaceFailureRoute(
            operation="project.folder.list",
            resource_type="project_folder",
        ),
        "create_project_folder": WorkspaceFailureRoute(
            operation="project.folder.create",
            resource_type="project_folder",
        ),
        "rename_project_folder": WorkspaceFailureRoute(
            operation="project.folder.rename",
            resource_type="project_folder",
            resource_path_param="folder_id",
        ),
        "delete_project_folder": WorkspaceFailureRoute(
            operation="project.folder.delete",
            resource_type="project_folder",
            resource_path_param="folder_id",
        ),
        "assign_project_folder": WorkspaceFailureRoute(
            operation="project.folder.assign",
            resource_type="saved_project",
            resource_path_param="project_id",
        ),
        "archive_project": WorkspaceFailureRoute(
            operation="project.archive",
            resource_type="saved_project",
            resource_path_param="project_id",
        ),
        "restore_project": WorkspaceFailureRoute(
            operation="project.restore",
            resource_type="saved_project",
            resource_path_param="project_id",
        ),
        "star_project": WorkspaceFailureRoute(
            operation="project.star",
            resource_type="saved_project",
            resource_path_param="project_id",
        ),
        "unstar_project": WorkspaceFailureRoute(
            operation="project.unstar",
            resource_type="saved_project",
            resource_path_param="project_id",
        ),
        "record_project_open": WorkspaceFailureRoute(
            operation="project.open.record",
            resource_type="saved_project",
            resource_path_param="project_id",
        ),
    }
)


def workspace_failure_metadata(
    request: Request,
) -> tuple[str, UUID | None, str | None, str | None] | None:
    route = request.scope.get("route")
    route_name = getattr(route, "name", None)
    if not isinstance(route_name, str):
        return None
    failure_route = _WORKSPACE_FAILURE_ROUTES.get(route_name)
    if failure_route is None:
        return None

    workspace_id: UUID | None = None
    raw_workspace_id = request.path_params.get("workspace_id")
    if isinstance(raw_workspace_id, str):
        try:
            workspace_id = UUID(raw_workspace_id)
        except ValueError:
            workspace_id = None

    resource_id: str | None = None
    if failure_route.resource_path_param is not None:
        raw_resource_id = request.path_params.get(failure_route.resource_path_param)
        if isinstance(raw_resource_id, str):
            try:
                resource_id = str(UUID(raw_resource_id))
            except ValueError:
                resource_id = None
    return (
        failure_route.operation,
        workspace_id,
        failure_route.resource_type,
        resource_id,
    )


async def _audit_workspace_failure(request: Request, error_code: str) -> None:
    if getattr(request.state, "auth_failure_audited", False):
        return
    metadata = workspace_failure_metadata(request)
    if metadata is None:
        return
    operation, workspace_id, resource_type, resource_id = metadata
    await get_identity(request.app).auth_service.audit_request_failure(
        request,
        operation=operation,
        error_code=error_code,
        workspace_id=workspace_id,
        resource_type=resource_type,
        resource_id=resource_id,
    )


async def _audit_auth_failure(request: Request, error_code: str) -> None:
    if getattr(request.state, "auth_failure_audited", False):
        return
    if request.url.path.startswith("/v1/auth/") and not request.url.path.endswith(
        ("/oidc/login", "/oidc/callback")
    ):
        await get_identity(request.app).auth_service.audit_request_failure(
            request,
            operation="auth.session.request",
            error_code=error_code,
        )


async def _request_validation_error_handler(
    request: Request,
    exception: Exception,
) -> Response:
    if not isinstance(exception, RequestValidationError):
        raise exception

    redacted_errors = [
        {key: value for key, value in error.items() if key not in {"input", "ctx"}}
        for error in exception.errors()
    ]
    is_oidc_callback = request.url.path.endswith("/auth/oidc/callback")
    is_oidc_login = request.url.path.endswith("/auth/oidc/login")

    if is_oidc_login:
        login_auth = get_identity(request.app).auth_service
        abuse_keys = login_auth.browser_abuse_keys(request)
        allowed = await login_auth.abuse.allow_login_start(
            abuse_keys.browser_key,
            abuse_keys.network_key,
        )
        spec = REQUEST_VALIDATION_SPEC if allowed else HTTP_CAPACITY_SPEC
        failure = _http_failure(
            exception,
            operation="http.request.validate" if allowed else "http.request.limit",
            spec=spec,
        )
        await login_auth.audit_request_failure(
            request,
            operation="oidc.login.start",
            error_code="validation_failed" if allowed else "rate_limited",
        )
        return JSONResponse(
            status_code=422 if allowed else 429,
            content={
                "detail": redacted_errors if allowed else "Too many login attempts",
                "code": failure.code,
                "error_id": str(failure.error_id),
            },
        )

    if is_oidc_callback:
        auth = get_identity(request.app).auth_service
        allowed = await auth.cleanup_malformed_callback(request)
        spec = REQUEST_VALIDATION_SPEC if allowed else HTTP_CAPACITY_SPEC
        failure = _http_failure(
            exception,
            operation="http.request.validate" if allowed else "http.request.limit",
            spec=spec,
        )
        error_code = "validation_failed" if allowed else "rate_limited"
        await auth.audit_request_failure(
            request,
            operation="oidc.login.callback",
            error_code=error_code,
        )
        response = JSONResponse(
            status_code=422 if allowed else 429,
            content={
                "detail": redacted_errors if allowed else "Too many callback attempts",
                "code": failure.code,
                "error_id": str(failure.error_id),
            },
        )
        auth.clear_transaction_cookie(response)
        return response

    failure = _http_failure(
        exception,
        operation="http.request.validate",
        spec=REQUEST_VALIDATION_SPEC,
    )
    await _audit_workspace_failure(request, "validation_failed")

    return JSONResponse(
        status_code=422,
        content={
            "detail": redacted_errors,
            "code": failure.code,
            "error_id": str(failure.error_id),
        },
    )


async def _grafy_core_error_handler(
    request: Request,
    exception: Exception,
) -> JSONResponse:
    if not isinstance(exception, GrafyCoreError):
        raise exception
    spec = exception.failure_spec
    if spec is None:
        raise exception

    failure = _http_failure(
        exception,
        spec=spec,
    )
    if isinstance(exception, NotFoundError):
        audit_code = "not_found"
    elif isinstance(exception, CapabilityDeniedError):
        audit_code = "capability_denied"
    elif isinstance(exception, UserDisabledError):
        audit_code = "disabled_user"
    elif isinstance(exception, IdentityInvariantError):
        audit_code = "identity_invariant"
    else:
        audit_code = failure.code

    await _audit_workspace_failure(request, audit_code)
    if isinstance(exception, NotFoundError):
        await _audit_auth_failure(request, audit_code)

    return _failure_response(
        failure,
        status_code=failure_status(spec.kind),
    )


async def _render_http_error(
    request: Request,
    exception: Exception,
    *,
    status_code: int,
    detail: object,
    headers: Mapping[str, str] | None,
) -> Response:
    """Keep intentional HTTP errors intact and log server failures with their cause."""
    error_code = "not_found" if status_code == 404 else "http_error"
    await _audit_workspace_failure(request, error_code)
    await _audit_auth_failure(request, error_code)
    if status_code >= 500:
        logger.error(
            "http_request_failed",
            status_code=status_code,
            exc_info=(type(exception), exception, exception.__traceback__),
        )
    response_headers = dict(headers) if headers is not None else None
    if not is_body_allowed_for_status_code(status_code):
        return Response(status_code=status_code, headers=response_headers)
    return JSONResponse(
        {"detail": detail},
        status_code=status_code,
        headers=response_headers,
    )


async def _http_error_handler(request: Request, exception: Exception) -> Response:
    if not isinstance(exception, HTTPException):
        raise exception
    return await _render_http_error(
        request,
        exception,
        status_code=exception.status_code,
        detail=exception.detail,
        headers=exception.headers,
    )


def register_http_error_handler(
    app: FastAPI,
    error_type: type[ErrorT],
    *,
    status_code: int,
    detail: Callable[[ErrorT], object] | None = None,
    headers: Mapping[str, str] | None = None,
) -> None:
    """Register one exception type with a detail renderer typed to that type."""

    async def handle(request: Request, exception: Exception) -> Response:
        if not isinstance(exception, error_type):
            raise exception
        return await _render_http_error(
            request,
            exception,
            status_code=status_code,
            detail=str(exception) if detail is None else detail(exception),
            headers=headers,
        )

    app.add_exception_handler(error_type, handle)


def _route_template(request: Request) -> str:
    route = request.scope.get("route")
    if isinstance(route, BaseRoute):
        path = getattr(route, "path", None)
        if isinstance(path, str):
            return path
    return "unmatched"


async def _request_logging_middleware(
    request: Request,
    call_next: Callable[[Request], Awaitable[Response]],
) -> Response:
    request_id = uuid4()
    request.state.request_id = request_id
    started_at = time.perf_counter()

    structlog.contextvars.clear_contextvars()
    with structlog.contextvars.bound_contextvars(request_id=str(request_id)):
        response = await call_next(request)
        response.headers["X-Request-ID"] = str(request_id)
        logger.info(
            "http_request_completed",
            method=request.method,
            route=_route_template(request),
            status_code=response.status_code,
            duration_ms=round((time.perf_counter() - started_at) * 1_000, 3),
        )
        return response


def register_global_http_error_handlers(app: FastAPI) -> None:
    """Register handlers that do not belong to a feature implementation."""
    app.add_exception_handler(
        RequestValidationError,
        _request_validation_error_handler,
    )
    app.add_exception_handler(HTTPException, _http_error_handler)
    app.add_exception_handler(GrafyCoreError, _grafy_core_error_handler)


def register_request_logging_middleware(app: FastAPI) -> None:
    """Install the request-id and completion-log middleware last."""
    app.middleware("http")(_request_logging_middleware)


__all__ = [
    "register_global_http_error_handlers",
    "register_http_error_handler",
    "register_request_logging_middleware",
]
