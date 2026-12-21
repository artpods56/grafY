"""Composition of global RFC 9457 HTTP error handlers and failure auditing."""

from uuid import UUID

from fastapi import FastAPI, Request
from grafy_core.domain.errors import NotFoundError
from starlette.exceptions import HTTPException as StarletteHTTPException

from grafy_api.features.auth.audit import (
    failure_audit_code,
    is_audited_auth_session_path,
)
from grafy_api.ports.tiler import ImageProxyError
from grafy_api.shared.app_state import get_identity
from grafy_api.shared.audit import audit_target_of
from grafy_api.shared.failures import http_error_code, http_error_title
from grafy_api.shared.http_errors import (
    register_global_http_error_handlers,
    register_http_error_handler,
    register_request_logging_middleware,
)


def _uuid_path_param(request: Request, name: str) -> UUID | None:
    raw_value = request.path_params.get(name)
    if not isinstance(raw_value, str):
        return None
    try:
        return UUID(raw_value)
    except ValueError:
        return None


async def _audit_request_failure(
    request: Request,
    exception: Exception,
    *,
    status_code: int,
    error_code: str,
) -> None:
    del status_code
    if getattr(request.state, "auth_failure_audited", False):
        return
    resolved_code = failure_audit_code(exception, error_code)
    target = audit_target_of(request)
    if target is not None:
        workspace_id = _uuid_path_param(request, "workspace_id")
        resource_id: str | None = None
        if target.resource_path_param is not None:
            parsed = _uuid_path_param(request, target.resource_path_param)
            resource_id = str(parsed) if parsed is not None else None
        await get_identity(request.app).auth_service.audit_request_failure(
            request,
            operation=target.operation,
            error_code=resolved_code,
            workspace_id=workspace_id,
            resource_type=target.resource_type,
            resource_id=resource_id,
        )
    if is_audited_auth_session_path(request.url.path) and isinstance(
        exception, (NotFoundError, StarletteHTTPException)
    ):
        await get_identity(request.app).auth_service.audit_request_failure(
            request,
            operation="auth.session.request",
            error_code=resolved_code,
        )


def register_http_error_handlers(app: FastAPI) -> None:
    register_global_http_error_handlers(app, on_failure=_audit_request_failure)
    # ImageProxyError carries a dynamic upstream HTTP status (502/503) and Retry-After
    # from the tiler adapter, so it stays registered at the HTTP edge.
    register_http_error_handler(
        app,
        ImageProxyError,
        status_code=lambda error: error.status,
        code=lambda error: http_error_code(error.status),
        title=lambda error: http_error_title(error.status),
        headers=lambda error: (
            {"Retry-After": error.retry_after} if error.retry_after else None
        ),
        on_failure=_audit_request_failure,
    )
    register_request_logging_middleware(app, on_failure=_audit_request_failure)


__all__ = ["register_http_error_handlers"]
