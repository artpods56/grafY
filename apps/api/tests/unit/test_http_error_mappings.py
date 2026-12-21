from uuid import UUID

import pytest
from grafy_api.shared.failures import failure_status, problem_payload
from grafy_core.domain.errors import FailureKind

_TURN_ID = UUID("00000000-0000-4000-8000-0000000000a1")


def test_reserved_problem_extension_name_is_rejected() -> None:
    with pytest.raises(ValueError, match="reserved"):
        problem_payload(
            status_code=400,
            code="example.failed",
            title="Failed",
            detail="Failed",
            instance="/example",
            error_id=_TURN_ID,
            extensions={"code": "overwrite"},
        )


def test_failure_status_mapping_is_unchanged() -> None:
    assert {kind: failure_status(kind) for kind in FailureKind} == {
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
    }
