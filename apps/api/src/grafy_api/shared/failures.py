"""Transport-independent construction of the public RFC 9457 failure envelope."""

from collections.abc import Mapping, Sequence
from typing import cast
from uuid import UUID, uuid4

from grafy_core.domain.errors import (
    Failure,
    FailureKind,
    FailureSpec,
    GrafyCoreError,
    validate_problem_extensions,
)
from pydantic import BaseModel, ConfigDict

PROBLEM_JSON_MEDIA_TYPE = "application/problem+json"
PROBLEM_TYPE_PREFIX = "urn:grafy:error:"
_MAX_DETAIL_LENGTH = 2_000
_MAX_SUMMARY_ERRORS = 3

REQUEST_VALIDATION_SPEC = FailureSpec(
    code="request.validation_failed",
    kind=FailureKind.VALIDATION,
    public_message="Request validation failed",
    title="Request validation failed",
)
HTTP_CAPACITY_SPEC = FailureSpec(
    code="http.capacity_exceeded",
    kind=FailureKind.CAPACITY,
    public_message="Request capacity exceeded",
    title="Request capacity exceeded",
)
HTTP_INTERNAL_SPEC = FailureSpec(
    code="http.internal_error",
    kind=FailureKind.INTERNAL,
    public_message="Internal server error",
    title="Internal server error",
)

_HTTP_STATUS_CODES: dict[int, str] = {
    400: "http.bad_request",
    401: "http.unauthorized",
    403: "http.forbidden",
    404: "http.not_found",
    405: "http.method_not_allowed",
    408: "http.request_timeout",
    409: "http.conflict",
    413: "http.payload_too_large",
    422: "http.unprocessable_content",
    429: "http.capacity_exceeded",
    500: "http.internal_error",
    502: "http.bad_gateway",
    503: "http.service_unavailable",
}

_HTTP_STATUS_TITLES: dict[int, str] = {
    400: "Bad request",
    401: "Authentication required",
    403: "Forbidden",
    404: "Not found",
    405: "Method not allowed",
    408: "Request timeout",
    409: "Conflict",
    413: "Payload too large",
    422: "Unprocessable content",
    429: "Too many requests",
    500: "Internal server error",
    502: "Bad gateway",
    503: "Service unavailable",
}


class ProblemDetails(BaseModel):
    """RFC 9457 Problem Details envelope emitted by every HTTP error response."""

    model_config = ConfigDict(extra="allow")

    type: str
    title: str
    status: int
    detail: str
    instance: str
    code: str
    error_id: UUID


def http_error_code(status_code: int) -> str:
    return _HTTP_STATUS_CODES.get(status_code, f"http.status_{status_code}")


def http_error_title(status_code: int) -> str:
    return _HTTP_STATUS_TITLES.get(status_code, f"HTTP {status_code}")


def failure_status(kind: FailureKind) -> int:
    """Return the HTTP status associated with a failure kind."""
    return {
        FailureKind.BAD_REQUEST: 400,
        FailureKind.UNAUTHENTICATED: 401,
        FailureKind.FORBIDDEN: 403,
        FailureKind.NOT_FOUND: 404,
        FailureKind.TIMEOUT: 408,
        FailureKind.CONFLICT: 409,
        FailureKind.PAYLOAD_TOO_LARGE: 413,
        FailureKind.VALIDATION: 422,
        FailureKind.CAPACITY: 429,
        FailureKind.UNAVAILABLE: 503,
        FailureKind.INTERNAL: 500,
    }[kind]


def _bounded_detail(message: str) -> str:
    trimmed = message.strip()
    if trimmed == "":
        return "Request failed"
    if len(trimmed) > _MAX_DETAIL_LENGTH:
        return trimmed[:_MAX_DETAIL_LENGTH]
    return trimmed


def failure_from_exception(
    exception: Exception,
    *,
    spec: FailureSpec,
) -> Failure:
    """Build a failure without exposing diagnostics from the exception."""
    message = spec.public_message
    if isinstance(exception, GrafyCoreError) and exception.public_message is not None:
        message = _bounded_detail(exception.public_message)
    return Failure(
        error_id=uuid4(),
        code=spec.code,
        kind=spec.kind,
        message=message,
    )


def problem_payload(
    *,
    status_code: int,
    code: str,
    title: str,
    detail: str,
    instance: str,
    error_id: UUID,
    extensions: Mapping[str, object] | None = None,
) -> dict[str, object]:
    """Build a flat RFC 9457 Problem Details JSON object."""
    payload: dict[str, object] = {
        "type": f"{PROBLEM_TYPE_PREFIX}{code}",
        "title": title,
        "status": status_code,
        "detail": _bounded_detail(detail),
        "instance": instance,
        "code": code,
        "error_id": str(error_id),
    }
    if extensions:
        payload.update(validate_problem_extensions(extensions))
    return payload


def failure_payload(
    failure: Failure,
    *,
    status_code: int,
    title: str,
    instance: str,
    extensions: Mapping[str, object] | None = None,
) -> dict[str, object]:
    """Serialize a typed Failure as an RFC 9457 Problem Details object."""
    return problem_payload(
        status_code=status_code,
        code=failure.code,
        title=title,
        detail=failure.message,
        instance=instance,
        error_id=failure.error_id,
        extensions=extensions,
    )


def summarize_validation_errors(
    errors: Sequence[Mapping[str, object]],
    *,
    fallback: str = "Request validation failed",
) -> str:
    """Summarize the first few Pydantic/FastAPI validation errors into one string."""
    if not errors:
        return fallback
    parts: list[str] = []
    for error in errors[:_MAX_SUMMARY_ERRORS]:
        raw_loc = error.get("loc")
        if isinstance(raw_loc, Sequence) and not isinstance(raw_loc, (str, bytes)):
            loc = ".".join(
                str(segment) for segment in cast(Sequence[object], raw_loc)
            )
        else:
            loc = ""
        msg = str(error.get("msg") or "Invalid value")
        parts.append(f"{loc}: {msg}" if loc else msg)
    omitted = len(errors) - len(parts)
    if omitted > 0:
        parts.append(f"and {omitted} more")
    return _bounded_detail("; ".join(parts))


class WorkbenchOperationError(GrafyCoreError):
    """Expected application error that a workbench route can render."""

    failure_spec = FailureSpec(
        code="workbench.operation_failed",
        kind=FailureKind.BAD_REQUEST,
        public_message="Operation failed",
    )

    @property
    def public_message(self) -> str:
        return str(self)


class ArtifactContentUnavailableError(WorkbenchOperationError):
    """An artifact exists, but its persisted content cannot be read safely."""

    failure_spec = FailureSpec(
        code="artifact.content_unavailable",
        kind=FailureKind.INTERNAL,
        public_message="Artifact content is unavailable",
    )


__all__ = [
    "ArtifactContentUnavailableError",
    "HTTP_CAPACITY_SPEC",
    "HTTP_INTERNAL_SPEC",
    "PROBLEM_JSON_MEDIA_TYPE",
    "PROBLEM_TYPE_PREFIX",
    "ProblemDetails",
    "REQUEST_VALIDATION_SPEC",
    "WorkbenchOperationError",
    "failure_from_exception",
    "failure_payload",
    "failure_status",
    "http_error_code",
    "http_error_title",
    "problem_payload",
    "summarize_validation_errors",
]
