"""Global RFC 9457 HTTP error transport and request logging."""

import time
from collections.abc import Awaitable, Callable, Mapping, Sequence
from typing import TypeVar, cast
from uuid import UUID, uuid4

import structlog
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response
from fastapi.utils import is_body_allowed_for_status_code
from opentelemetry.trace import get_current_span
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.routing import BaseRoute

from grafy_core.domain.errors import (
    RESERVED_PROBLEM_FIELDS,
    Failure,
    FailureKind,
    FailureSpec,
    GrafyCoreError,
)

from grafy_api.shared.audit import FailureAuditHook
from grafy_api.shared.failures import (
    HTTP_INTERNAL_SPEC,
    PROBLEM_JSON_MEDIA_TYPE,
    REQUEST_VALIDATION_SPEC,
    failure_from_exception,
    failure_status,
    http_error_code,
    http_error_title,
    problem_payload,
    summarize_validation_errors,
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


def problem_response(
    request: Request,
    *,
    status_code: int,
    code: str,
    title: str,
    detail: str,
    error_id: UUID | None = None,
    extensions: Mapping[str, object] | None = None,
    headers: Mapping[str, str] | None = None,
) -> Response:
    """Build an RFC 9457 Problem Details response with path-only instance."""
    response_headers = dict(headers) if headers is not None else None
    if not is_body_allowed_for_status_code(status_code):
        return Response(status_code=status_code, headers=response_headers)
    resolved_error_id = error_id if error_id is not None else uuid4()
    return JSONResponse(
        status_code=status_code,
        content=problem_payload(
            status_code=status_code,
            code=code,
            title=title,
            detail=detail,
            instance=request.url.path,
            error_id=resolved_error_id,
            extensions=extensions,
        ),
        media_type=PROBLEM_JSON_MEDIA_TYPE,
        headers=response_headers,
    )


def redact_validation_errors(
    errors: Sequence[Mapping[str, object]],
) -> list[dict[str, object]]:
    """Strip request input and validation context before returning errors."""
    return [
        {key: value for key, value in error.items() if key not in {"input", "ctx"}}
        for error in errors
    ]


async def _notify_failure(
    on_failure: FailureAuditHook | None,
    request: Request,
    exception: Exception,
    *,
    status_code: int,
    error_code: str,
) -> None:
    if on_failure is None:
        return
    try:
        await on_failure(
            request,
            exception,
            status_code=status_code,
            error_code=error_code,
        )
    except Exception:
        logger.exception(
            "failure_audit_hook_failed",
            status_code=status_code,
            error_code=error_code,
        )


def _normalize_http_detail(
    raw_detail: object,
    *,
    status_code: int,
) -> tuple[str, dict[str, object]]:
    if isinstance(raw_detail, str):
        return raw_detail, {}
    if isinstance(raw_detail, Mapping):
        mapping = cast(Mapping[str, object], raw_detail)
        message = mapping.get("message")
        detail_value = mapping.get("detail")
        if isinstance(message, str):
            text = message
        elif isinstance(detail_value, str):
            text = detail_value
        else:
            text = http_error_title(status_code)
        extensions = {
            key: value
            for key, value in mapping.items()
            if key not in {"message"} and key not in RESERVED_PROBLEM_FIELDS
        }
        if (
            "code" in mapping
            and isinstance(mapping["code"], str)
            and "rejection_code" not in extensions
        ):
            extensions["rejection_code"] = mapping["code"]
        return text, extensions
    if isinstance(raw_detail, Sequence) and not isinstance(raw_detail, (str, bytes)):
        items = [
            cast(Mapping[str, object], item)
            for item in cast(Sequence[object], raw_detail)
            if isinstance(item, Mapping)
        ]
        if items:
            redacted = redact_validation_errors(items)
            return summarize_validation_errors(redacted), {"errors": redacted}
    return http_error_title(status_code), {}


def _route_template(request: Request) -> str:
    route = request.scope.get("route")
    if isinstance(route, BaseRoute):
        path = getattr(route, "path", None)
        if isinstance(path, str):
            return path
    return "unmatched"


async def _render_http_error(
    request: Request,
    exception: Exception,
    *,
    status_code: int,
    code: str,
    title: str,
    detail: str,
    extensions: Mapping[str, object] | None,
    headers: Mapping[str, str] | None,
    on_failure: FailureAuditHook | None,
) -> Response:
    error_id = uuid4()
    audit_code = "not_found" if status_code == 404 else "http_error"
    await _notify_failure(
        on_failure,
        request,
        exception,
        status_code=status_code,
        error_code=audit_code,
    )
    if status_code >= 500:
        logger.error(
            "http_request_failed",
            error_id=str(error_id),
            code=code,
            status_code=status_code,
            exc_info=(type(exception), exception, exception.__traceback__),
        )
    else:
        logger.info(
            "http_request_rejected",
            error_id=str(error_id),
            code=code,
            status_code=status_code,
            detail=detail,
        )
    return problem_response(
        request,
        status_code=status_code,
        code=code,
        title=title,
        detail=detail,
        error_id=error_id,
        extensions=extensions,
        headers=headers,
    )


def register_http_error_handler(
    app: FastAPI,
    error_type: type[ErrorT],
    *,
    status_code: int | Callable[[ErrorT], int],
    code: str | Callable[[ErrorT], str],
    title: str | Callable[[ErrorT], str],
    detail: Callable[[ErrorT], str] | None = None,
    headers: Mapping[str, str]
    | Callable[[ErrorT], Mapping[str, str] | None]
    | None = None,
    extensions: Callable[[ErrorT], Mapping[str, object]] | None = None,
    on_failure: FailureAuditHook | None = None,
) -> None:
    """Register one exception type rendered as RFC 9457 Problem Details."""

    async def handle(request: Request, exception: Exception) -> Response:
        if not isinstance(exception, error_type):
            raise exception
        resolved_status = (
            status_code(exception) if callable(status_code) else status_code
        )
        resolved_code = code(exception) if callable(code) else code
        resolved_title = title(exception) if callable(title) else title
        resolved_detail = str(exception) if detail is None else detail(exception)
        resolved_headers = headers(exception) if callable(headers) else headers
        resolved_extensions = None if extensions is None else extensions(exception)
        return await _render_http_error(
            request,
            exception,
            status_code=resolved_status,
            code=resolved_code,
            title=resolved_title,
            detail=resolved_detail,
            extensions=resolved_extensions,
            headers=resolved_headers,
            on_failure=on_failure,
        )

    app.add_exception_handler(error_type, handle)


def register_global_http_error_handlers(
    app: FastAPI,
    *,
    on_failure: FailureAuditHook | None = None,
) -> None:
    """Register handlers that do not belong to a feature implementation."""

    async def validation_handler(
        request: Request,
        exception: Exception,
    ) -> Response:
        if not isinstance(exception, RequestValidationError):
            raise exception
        redacted_errors = redact_validation_errors(exception.errors())
        failure = _http_failure(
            exception,
            operation="http.request.validate",
            spec=REQUEST_VALIDATION_SPEC,
        )
        await _notify_failure(
            on_failure,
            request,
            exception,
            status_code=422,
            error_code="validation_failed",
        )
        return problem_response(
            request,
            status_code=422,
            code=failure.code,
            title=REQUEST_VALIDATION_SPEC.resolved_title,
            detail=summarize_validation_errors(
                redacted_errors,
                fallback=failure.message,
            ),
            error_id=failure.error_id,
            extensions={"errors": redacted_errors},
        )

    async def http_handler(
        request: Request,
        exception: Exception,
    ) -> Response:
        if not isinstance(exception, StarletteHTTPException):
            raise exception
        detail_text, extensions = _normalize_http_detail(
            exception.detail,
            status_code=exception.status_code,
        )
        return await _render_http_error(
            request,
            exception,
            status_code=exception.status_code,
            code=http_error_code(exception.status_code),
            title=http_error_title(exception.status_code),
            detail=detail_text,
            extensions=extensions or None,
            headers=exception.headers,
            on_failure=on_failure,
        )

    async def core_error_handler(
        request: Request,
        exception: Exception,
    ) -> Response:
        if not isinstance(exception, GrafyCoreError):
            raise exception
        spec = exception.failure_spec
        if spec is None:
            raise exception
        failure = _http_failure(exception, spec=spec)
        status_code = failure_status(spec.kind)
        await _notify_failure(
            on_failure,
            request,
            exception,
            status_code=status_code,
            error_code=failure.code,
        )
        return problem_response(
            request,
            status_code=status_code,
            code=failure.code,
            title=spec.resolved_title,
            detail=failure.message,
            error_id=failure.error_id,
            extensions=exception.extensions or None,
            headers=exception.headers or None,
        )

    app.add_exception_handler(RequestValidationError, validation_handler)
    app.add_exception_handler(StarletteHTTPException, http_handler)
    app.add_exception_handler(GrafyCoreError, core_error_handler)


def register_request_logging_middleware(
    app: FastAPI,
    *,
    on_failure: FailureAuditHook | None = None,
) -> None:
    """Install request-id, catch-all 500 Problem Details, and completion logging.

    Unexpected exceptions are caught inside this middleware (rather than Starlette's
    outermost ``ServerErrorMiddleware``) so CORS headers and ``X-Request-ID`` stay on
    every 500 response.
    """

    async def _request_logging_middleware(
        request: Request,
        call_next: Callable[[Request], Awaitable[Response]],
    ) -> Response:
        request_id = uuid4()
        request.state.request_id = request_id
        span = get_current_span()
        span.set_attribute("grafy.request_id", str(request_id))
        started_at = time.perf_counter()

        structlog.contextvars.clear_contextvars()
        with structlog.contextvars.bound_contextvars(request_id=str(request_id)):
            try:
                response = await call_next(request)
            except Exception as exception:
                failure = _http_failure(
                    exception,
                    spec=HTTP_INTERNAL_SPEC,
                    operation="http.request.unhandled",
                )
                await _notify_failure(
                    on_failure,
                    request,
                    exception,
                    status_code=500,
                    error_code=failure.code,
                )
                response = problem_response(
                    request,
                    status_code=500,
                    code=failure.code,
                    title=HTTP_INTERNAL_SPEC.resolved_title,
                    detail=failure.message,
                    error_id=failure.error_id,
                )
            response.headers["X-Request-ID"] = str(request_id)
            route = _route_template(request)
            span.set_attribute("http.route", route)
            logger.info(
                "http_request_completed",
                method=request.method,
                route=route,
                status_code=response.status_code,
                duration_ms=round((time.perf_counter() - started_at) * 1_000, 3),
            )
            return response

    app.middleware("http")(_request_logging_middleware)


__all__ = [
    "problem_response",
    "redact_validation_errors",
    "register_global_http_error_handlers",
    "register_http_error_handler",
    "register_request_logging_middleware",
]
