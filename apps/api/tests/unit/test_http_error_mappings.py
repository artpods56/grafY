from grafy_api.shared.failures import failure_status
from grafy_core.domain.errors import FailureKind


def test_failure_status_mapping_is_unchanged() -> None:
    assert {kind: failure_status(kind) for kind in FailureKind} == {
        FailureKind.VALIDATION: 422,
        FailureKind.UNAUTHENTICATED: 401,
        FailureKind.FORBIDDEN: 403,
        FailureKind.NOT_FOUND: 404,
        FailureKind.CONFLICT: 409,
        FailureKind.CAPACITY: 429,
        FailureKind.UNAVAILABLE: 503,
        FailureKind.INTERNAL: 500,
    }
