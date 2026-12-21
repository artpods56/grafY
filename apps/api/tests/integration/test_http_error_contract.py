"""The public RFC 9457 HTTP contract of the error handlers and OIDC validation.

Each test mounts the real handlers from ``register_http_error_handlers`` on a bare app and
raises the exception a service would raise, so assertions reflect what clients actually
receive.
"""

from collections.abc import Iterator
from typing import Any, cast
from uuid import UUID

import pytest
from fastapi import FastAPI, Request, Response
from fastapi.testclient import TestClient
from grafy_api.bootstrap.errors import register_http_error_handlers
from grafy_api.features.agents.errors import AgentTurnConflictError
from grafy_api.features.artifacts.http import image_response
from grafy_api.features.artifacts.images.contracts import ImageRead
from grafy_api.features.auth.contracts import OIDC_TRANSACTION_COOKIE, BrowserAbuseKeys
from grafy_api.features.auth.http import clear_transaction_cookie
from grafy_api.features.auth.router import router as auth_router
from grafy_api.features.credentials.errors import CredentialVerificationFailedError
from grafy_api.features.runs.contracts import RunRejectedError
from grafy_api.features.uploads.errors import UploadTooLargeError
from grafy_api.ports.tiler import ImageProxyError
from grafy_api.shared.app_state import AppIdentity
from grafy_api.shared.auth_dependencies import auth_service
from grafy_api.shared.failures import PROBLEM_JSON_MEDIA_TYPE
from grafy_core.domain.credentials import (
    CredentialVerificationResult,
    CredentialVerificationStatus,
)
from grafy_core.ports.agent_turns import AgentTurnBusyError
from httpx2 import Response as ClientResponse

_CONVERSATION_ID = UUID("00000000-0000-4000-8000-0000000000c1")
_RUNNING_TURN_ID = UUID("00000000-0000-4000-8000-0000000000a1")


class ErrorClient(TestClient):
    def __init__(self, app: FastAPI) -> None:
        super().__init__(app)
        self.outcomes: dict[str, BaseException] = {}


class _FakeAbuse:
    """Login-start limiting that answers a fixed yes or no."""

    def __init__(self, allow: bool) -> None:
        self.allow = allow

    async def allow_login_start(
        self, browser_key: str, network_key: str | None = None
    ) -> bool:
        return self.allow


class _FakeAuthService:
    """The slice of ``AuthService`` exercised by OIDC manual validation."""

    dev_login_enabled = False

    def __init__(self, *, allow: bool) -> None:
        self.abuse = _FakeAbuse(allow)
        self.allow_callback = allow
        self.audited: list[tuple[str, str]] = []
        self.cleaned_up = 0

    def browser_abuse_keys(self, request: Request) -> BrowserAbuseKeys:
        return BrowserAbuseKeys(browser_key="browser", network_key="network")

    async def cleanup_malformed_callback(self, request: Request) -> bool:
        self.cleaned_up += 1
        return self.allow_callback

    async def audit_request_failure(
        self, request: Request, *, operation: str, error_code: str, **_: object
    ) -> None:
        self.audited.append((operation, error_code))

    def clear_transaction_cookie(self, response: Response) -> None:
        clear_transaction_cookie(response)


def _oidc_client(auth: _FakeAuthService) -> TestClient:
    app = FastAPI()
    app.state.identity = AppIdentity(
        identity_uow_factory=cast(Any, None),
        identity_service=cast(Any, None),
        auth_service=cast(Any, auth),
    )
    app.dependency_overrides[auth_service] = lambda: auth
    app.include_router(auth_router, prefix="/api/v1")
    register_http_error_handlers(app)
    return TestClient(app)


def _assert_problem_headers(response: ClientResponse) -> None:
    assert response.headers["content-type"].startswith(PROBLEM_JSON_MEDIA_TYPE)
    body = response.json()
    UUID(body["error_id"])
    assert isinstance(body["detail"], str)
    assert body["status"] == response.status_code
    assert body["type"] == f"urn:grafy:error:{body['code']}"


def _assert_transaction_cookie_cleared(response: ClientResponse) -> None:
    cookie = response.headers["set-cookie"]
    assert cookie.startswith(f'{OIDC_TRANSACTION_COOKIE}="";') or cookie.startswith(
        f"{OIDC_TRANSACTION_COOKIE}=;"
    )
    assert "Max-Age=0" in cookie


@pytest.fixture
def client() -> Iterator[ErrorClient]:
    app = FastAPI()
    errors = ErrorClient(app)

    @app.get("/raise/{name}")
    async def raise_named(name: str) -> None:  # pyright: ignore[reportUnusedFunction]
        raise errors.outcomes[name]

    @app.get("/image/{status}")
    async def image(status: int, retry_after: str | None = None) -> Response:  # pyright: ignore[reportUnusedFunction]
        async def read() -> ImageRead:
            raise ImageProxyError(status, "Tiler is busy", retry_after)

        return await image_response(read())

    register_http_error_handlers(app)
    with errors:
        yield errors


def _raising(client: ErrorClient, name: str, error: BaseException) -> ClientResponse:
    """GET a route that raises ``error``, and return the response a client would see."""
    client.outcomes[name] = error
    return client.get(f"/raise/{name}")


def test_upload_over_the_limit_is_413_with_the_service_message(
    client: ErrorClient,
) -> None:
    response = _raising(
        client, "too-large", UploadTooLargeError("File exceeds the 10 MB limit")
    )

    assert response.status_code == 413
    _assert_problem_headers(response)
    body = response.json()
    assert body["code"] == "upload.too_large"
    assert body["detail"] == "File exceeds the 10 MB limit"
    assert body["instance"] == "/raise/too-large"


def test_upstream_busy_answer_carries_retry_after(client: ErrorClient) -> None:
    response = client.get("/image/503", params={"retry_after": "2"})

    assert response.status_code == 503
    _assert_problem_headers(response)
    assert response.json()["detail"] == "Tiler is busy"
    assert response.headers["Retry-After"] == "2"


def test_upstream_failure_without_a_hint_sends_no_retry_after(
    client: ErrorClient,
) -> None:
    response = client.get("/image/502")

    assert response.status_code == 502
    _assert_problem_headers(response)
    assert response.json()["detail"] == "Tiler is busy"
    assert "Retry-After" not in response.headers


def test_credential_verification_failure_offers_unverified_save_when_unreachable(
    client: ErrorClient,
) -> None:
    response = _raising(
        client,
        "unreachable",
        CredentialVerificationFailedError(
            CredentialVerificationResult(
                status=CredentialVerificationStatus.UNREACHABLE,
                message="The provider could not be reached",
                account_hint="acct-1234",
            )
        ),
    )

    assert response.status_code == 422
    _assert_problem_headers(response)
    body = response.json()
    assert body["code"] == "credential.verification_failed"
    assert body["detail"] == "The provider could not be reached"
    assert body["verification"] == {
        "status": "unreachable",
        "message": "The provider could not be reached",
        "account_hint": "acct-1234",
    }
    assert body["can_save_unverified"] is True


def test_credential_verification_failure_refuses_unverified_save_when_invalid(
    client: ErrorClient,
) -> None:
    response = _raising(
        client,
        "invalid",
        CredentialVerificationFailedError(
            CredentialVerificationResult(
                status=CredentialVerificationStatus.INVALID,
                message="The provider could not be reached",
                account_hint="acct-1234",
            )
        ),
    )

    assert response.status_code == 422
    _assert_problem_headers(response)
    body = response.json()
    assert body["verification"]["status"] == "invalid"
    assert body["can_save_unverified"] is False


def test_busy_agent_conversation_names_the_running_turn(client: ErrorClient) -> None:
    response = _raising(
        client,
        "busy",
        AgentTurnBusyError(_CONVERSATION_ID, _RUNNING_TURN_ID),
    )

    assert response.status_code == 409
    _assert_problem_headers(response)
    body = response.json()
    assert body["code"] == "agent.conversation_busy"
    assert body["detail"] == (
        f"Agent conversation {_CONVERSATION_ID} is running turn {_RUNNING_TURN_ID}"
    )
    assert body["turn_id"] == str(_RUNNING_TURN_ID)


def test_busy_agent_conversation_without_a_known_turn_has_a_null_turn_id(
    client: ErrorClient,
) -> None:
    response = _raising(client, "busy-unknown", AgentTurnBusyError(_CONVERSATION_ID))

    assert response.status_code == 409
    _assert_problem_headers(response)
    body = response.json()
    assert body["code"] == "agent.conversation_busy"
    assert body["turn_id"] is None


def test_busy_and_reused_turn_conflicts_are_distinguished_by_code(
    client: ErrorClient,
) -> None:
    busy = _raising(client, "busy-code", AgentTurnBusyError(_CONVERSATION_ID))
    reused = _raising(
        client,
        "reused",
        AgentTurnConflictError(_RUNNING_TURN_ID),
    )

    assert busy.status_code == reused.status_code == 409
    assert busy.json()["code"] != reused.json()["code"]
    assert reused.json()["code"] == "agent.turn_id_reused"
    assert reused.json()["turn_id"] == str(_RUNNING_TURN_ID)


def test_rejected_run_is_422_with_the_message_as_detail(client: ErrorClient) -> None:
    response = _raising(
        client,
        "rejected",
        RunRejectedError(
            "unknown_graph", "Graph does not exist", node_id="n1", field="graph"
        ),
    )

    assert response.status_code == 422
    _assert_problem_headers(response)
    body = response.json()
    assert body["detail"] == "Graph does not exist"
    assert body["rejection_code"] == "unknown_graph"
    assert body["node_id"] == "n1"
    assert body["field"] == "graph"


def test_oidc_login_validation_failure_is_422_with_redacted_detail() -> None:
    auth = _FakeAuthService(allow=True)
    with _oidc_client(auth) as test_client:
        response = test_client.get(
            "/api/v1/auth/oidc/login", params={"return_path": "/" * 2049}
        )

    assert response.status_code == 422
    _assert_problem_headers(response)
    body = response.json()
    assert body["code"] == "request.validation_failed"
    assert body["instance"] == "/api/v1/auth/oidc/login"
    assert body["errors"]
    assert all("input" not in error and "ctx" not in error for error in body["errors"])
    assert auth.audited == [("oidc.login.start", "validation_failed")]


def test_oidc_login_validation_failure_over_the_limit_is_429() -> None:
    auth = _FakeAuthService(allow=False)
    with _oidc_client(auth) as test_client:
        response = test_client.get(
            "/api/v1/auth/oidc/login", params={"return_path": "/" * 2049}
        )

    assert response.status_code == 429
    _assert_problem_headers(response)
    body = response.json()
    assert body["detail"] == "Too many login attempts"
    assert body["code"] == "http.capacity_exceeded"
    assert body["instance"] == "/api/v1/auth/oidc/login"
    assert auth.audited == [("oidc.login.start", "rate_limited")]


def test_oidc_callback_validation_failure_clears_the_transaction_cookie() -> None:
    auth = _FakeAuthService(allow=True)
    with _oidc_client(auth) as test_client:
        response = test_client.get(
            "/api/v1/auth/oidc/callback",
            params={"code": "x" * 4097, "state": "secret-state"},
        )

    assert response.status_code == 422
    _assert_problem_headers(response)
    body = response.json()
    assert body["code"] == "request.validation_failed"
    assert body["instance"] == "/api/v1/auth/oidc/callback"
    assert "secret-state" not in response.text
    assert all("input" not in error and "ctx" not in error for error in body["errors"])
    _assert_transaction_cookie_cleared(response)
    assert auth.cleaned_up == 1
    assert auth.audited == [("oidc.login.callback", "validation_failed")]


def test_oidc_callback_over_the_limit_is_429_and_still_clears_the_cookie() -> None:
    auth = _FakeAuthService(allow=False)
    with _oidc_client(auth) as test_client:
        response = test_client.get(
            "/api/v1/auth/oidc/callback", params={"code": "x" * 4097}
        )

    assert response.status_code == 429
    _assert_problem_headers(response)
    body = response.json()
    assert body["detail"] == "Too many callback attempts"
    assert body["code"] == "http.capacity_exceeded"
    assert body["instance"] == "/api/v1/auth/oidc/callback"
    _assert_transaction_cookie_cleared(response)
    assert auth.cleaned_up == 1
    assert auth.audited == [("oidc.login.callback", "rate_limited")]
