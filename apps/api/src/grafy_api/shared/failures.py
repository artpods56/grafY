"""Transport-independent construction of the public failure envelope."""

from uuid import uuid4

from grafy_core.domain.errors import (
    Failure,
    FailureKind,
    FailureSpec,
    GrafyCoreError,
)

REQUEST_VALIDATION_SPEC = FailureSpec(
    code="request.validation_failed",
    kind=FailureKind.VALIDATION,
    public_message="Request validation failed",
)
HTTP_CAPACITY_SPEC = FailureSpec(
    code="http.capacity_exceeded",
    kind=FailureKind.CAPACITY,
    public_message="Request capacity exceeded",
)


def failure_status(kind: FailureKind) -> int:
    """Return the HTTP status historically associated with a failure kind."""
    return {
        FailureKind.VALIDATION: 422,
        FailureKind.UNAUTHENTICATED: 401,
        FailureKind.FORBIDDEN: 403,
        FailureKind.NOT_FOUND: 404,
        FailureKind.CONFLICT: 409,
        FailureKind.CAPACITY: 429,
        FailureKind.UNAVAILABLE: 503,
        FailureKind.INTERNAL: 500,
    }[kind]


def failure_from_exception(
    exception: Exception,
    *,
    spec: FailureSpec,
) -> Failure:
    """Build a failure without exposing diagnostics from the exception."""
    message = spec.public_message
    if isinstance(exception, GrafyCoreError) and exception.public_message is not None:
        message = exception.public_message
    return Failure(
        error_id=uuid4(),
        code=spec.code,
        kind=spec.kind,
        message=message,
    )


def failure_payload(failure: Failure) -> dict[str, object]:
    """Return the stable public fields carried by a typed failure."""
    return {
        "detail": failure.message,
        "code": failure.code,
        "error_id": str(failure.error_id),
    }


class WorkbenchOperationError(RuntimeError):
    """Expected application error that a workbench route can render."""


class ArtifactContentUnavailableError(WorkbenchOperationError):
    """An artifact exists, but its persisted content cannot be read safely."""


__all__ = [
    "ArtifactContentUnavailableError",
    "WorkbenchOperationError",
    "HTTP_CAPACITY_SPEC",
    "REQUEST_VALIDATION_SPEC",
    "failure_from_exception",
    "failure_payload",
    "failure_status",
]
