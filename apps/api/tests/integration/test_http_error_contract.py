"""The public HTTP contract of the error handlers: status, payload and headers.

Each test mounts the real handlers from ``register_http_error_handlers`` on a bare app and
raises the exception a service would raise, so the assertions are about what a client sees
and not about how the handler is written.
"""

from collections.abc import Iterator
from typing import Any, cast
from uuid import UUID

import pytest
from fastapi import FastAPI, Query, Request, Response
from fastapi.testclient import TestClient
from grafy_api.bootstrap.errors import register_http_error_handlers
from grafy_api.features.agents.errors import AgentTurnConflictError
from grafy_api.features.artifacts.http import image_response
from grafy_api.features.artifacts.images.contracts import ImageRead
from grafy_api.features.auth.contracts import OIDC_TRANSACTION_COOKIE, BrowserAbuseKeys
from grafy_api.features.auth.http import clear_transaction_cookie
from grafy_api.features.credentials.errors import CredentialVerificationFailedError
from grafy_api.features.runs.contracts import RunRejectedError
from grafy_api.features.uploads.errors import UploadTooLargeError
from grafy_api.ports.tiler import ImageProxyError
from grafy_api.shared.app_state import AppIdentity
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
    """The part of ``AuthService`` the validation handler reaches for on OIDC routes."""

    def __init__(self, *, allow: bool) -> None:
        self.abuse = _FakeAbuse(allow)
        self.allow_callback = allow
        self.audited: list[tuple[str, str]] = []

    def browser_abuse_keys(self, request: Request) -> BrowserAbuseKeys:
        return BrowserAbuseKeys(browser_key="browser", network_key="network")

    async def cleanup_malformed_callback(self, request: Request) -> bool:
        return self.allow_callback

    async def audit_request_failure(
        self, request: Request, *, operation: str, error_code: str, **_: object
    ) -> None:
        self.audited.append((operation, error_code))

    def clear_transaction_cookie(self, response: Response) -> None:
        clear_transaction_cookie(response)


def _app_with_identity(auth_service: _FakeAuthService) -> FastAPI:
    app = FastAPI()
    app.state.identity = AppIdentity(
        identity_uow_factory=cast(Any, None),
        identity_service=cast(Any, None),
        auth_service=cast(Any, auth_service),
    )
    return app


def _oidc_client(auth: _FakeAuthService, path: str, parameter: str) -> TestClient:
    """An app whose only route at ``path`` rejects ``?{parameter}=0`` as invalid."""
    app = _app_with_identity(auth)

    async def route(value: int = Query(alias=parameter, ge=1)) -> None:
        return None

    app.add_api_route(path, route, methods=["GET"])
    register_http_error_handlers(app)
    return TestClient(app)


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
    assert response.json() == {"detail": "File exceeds the 10 MB limit"}


def test_upstream_busy_answer_carries_retry_after(client: ErrorClient) -> None:
    response = client.get("/image/503", params={"retry_after": "2"})

    assert response.status_code == 503
    assert response.json() == {"detail": "Tiler is busy"}
    assert response.headers["Retry-After"] == "2"


def test_upstream_failure_without_a_hint_sends_no_retry_after(
    client: ErrorClient,
) -> None:
    response = client.get("/image/502")

    assert response.status_code == 502
    assert response.json() == {"detail": "Tiler is busy"}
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
    assert response.json() == {
        "detail": {
            "verification": {
                "status": "unreachable",
                "message": "The provider could not be reached",
                "account_hint": "acct-1234",
            },
            "can_save_unverified": True,
        }
    }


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
    body = response.json()["detail"]
    assert body["verification"]["status"] == "invalid"
    assert body["can_save_unverified"] is False


def test_busy_agent_conversation_names_the_running_turn(client: ErrorClient) -> None:
    response = _raising(
        client,
        "busy",
        AgentTurnBusyError(_CONVERSATION_ID, _RUNNING_TURN_ID),
    )

    assert response.status_code == 409
    assert response.json() == {
        "detail": {
            "code": "agent_conversation_busy",
            "message": (
                f"Agent conversation {_CONVERSATION_ID} is running turn "
                f"{_RUNNING_TURN_ID}"
            ),
            "turn_id": str(_RUNNING_TURN_ID),
        }
    }


def test_busy_agent_conversation_without_a_known_turn_has_a_null_turn_id(
    client: ErrorClient,
) -> None:
    response = _raising(client, "busy-unknown", AgentTurnBusyError(_CONVERSATION_ID))

    assert response.status_code == 409
    detail = response.json()["detail"]
    assert detail["code"] == "agent_conversation_busy"
    assert detail["turn_id"] is None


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
    assert busy.json()["detail"]["code"] != reused.json()["detail"]["code"]
    assert reused.json()["detail"]["code"] == "agent_turn_id_reused"
    assert reused.json()["detail"]["turn_id"] == str(_RUNNING_TURN_ID)


def test_rejected_run_is_422_with_the_message_as_detail(client: ErrorClient) -> None:
    response = _raising(
        client,
        "rejected",
        RunRejectedError(
            "unknown_graph", "Graph does not exist", node_id="n1", field="graph"
        ),
    )

    assert response.status_code == 422
    assert response.json() == {"detail": "Graph does not exist"}


def test_oidc_login_validation_failure_is_422_with_redacted_detail() -> None:
    auth = _FakeAuthService(allow=True)
    with _oidc_client(auth, "/api/v1/auth/oidc/login", "count") as test_client:
        response = test_client.get("/api/v1/auth/oidc/login", params={"count": "0"})

    assert response.status_code == 422
    body = response.json()
    assert body["code"] == "request.validation_failed"
    UUID(body["error_id"])
    assert body["detail"]
    assert all("input" not in error and "ctx" not in error for error in body["detail"])
    assert auth.audited == [("oidc.login.start", "validation_failed")]


def test_oidc_login_validation_failure_over_the_limit_is_429() -> None:
    auth = _FakeAuthService(allow=False)
    with _oidc_client(auth, "/api/v1/auth/oidc/login", "count") as test_client:
        response = test_client.get("/api/v1/auth/oidc/login", params={"count": "0"})

    assert response.status_code == 429
    body = response.json()
    assert body["detail"] == "Too many login attempts"
    assert body["code"] == "http.capacity_exceeded"
    UUID(body["error_id"])
    assert auth.audited == [("oidc.login.start", "rate_limited")]


def test_oidc_callback_validation_failure_clears_the_transaction_cookie() -> None:
    auth = _FakeAuthService(allow=True)
    with _oidc_client(auth, "/api/v1/auth/oidc/callback", "code") as test_client:
        response = test_client.get("/api/v1/auth/oidc/callback", params={"code": "0"})

    assert response.status_code == 422
    assert response.json()["code"] == "request.validation_failed"
    _assert_transaction_cookie_cleared(response)
    assert auth.audited == [("oidc.login.callback", "validation_failed")]


def test_oidc_callback_over_the_limit_is_429_and_still_clears_the_cookie() -> None:
    auth = _FakeAuthService(allow=False)
    with _oidc_client(auth, "/api/v1/auth/oidc/callback", "code") as test_client:
        response = test_client.get("/api/v1/auth/oidc/callback", params={"code": "0"})

    assert response.status_code == 429
    body = response.json()
    assert body["detail"] == "Too many callback attempts"
    assert body["code"] == "http.capacity_exceeded"
    _assert_transaction_cookie_cleared(response)
    assert auth.audited == [("oidc.login.callback", "rate_limited")]
