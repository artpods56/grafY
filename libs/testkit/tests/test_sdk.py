"""One SDK transport covers anonymous, session and PAT actors in tests."""

from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from grafy_api.features.auth.contracts import IssuedSession
from grafy_client.errors import AuthenticationError, error_body
from grafy_core.domain.identity import AuthSession
from grafy_testkit.api.sdk import TestSDK, asgi_client
from pydantic import SecretStr


@pytest.fixture
def session() -> IssuedSession:
    return IssuedSession(
        session=AuthSession(
            user_id=UUID(int=1),
            secret_digest=b"a",
            csrf_digest=b"b",
            expires_at=datetime.now(UTC) + timedelta(days=1),
        ),
        cookie_value="member",
        csrf_value="session-csrf",
    )


def test_blocking_calls_use_browser_cookies_and_share_the_lifespan(
    session: IssuedSession,
) -> None:
    app = FastAPI()

    @app.get("/v1/workspaces")
    async def workspaces(request: Request) -> list[dict[str, object]]:
        assert request.cookies["grafy_session"] == "member"
        return [
            {
                "id": str(UUID(int=2)),
                "role": "viewer",
                "kind": "shared",
                "name": "Archive",
                "slug": "archive",
                "capabilities": [],
            }
        ]

    app.add_api_route("/browser", workspaces)
    with TestClient(app) as browser:
        api = TestSDK(browser)
        api.authenticate(session)

        browser_response = api.browser.get("/browser")
        listing = api.workspaces.list_workspaces()
        raw = api.raw.get("/v1/workspaces")

        assert browser_response.status_code == 200
        assert listing.data[0].role == "viewer"
        assert raw.status_code == 200

        api.raw.cookies.clear()

        assert "grafy_session" not in browser.cookies


async def test_isolated_actors_and_checked_and_raw_errors(
    session: IssuedSession,
) -> None:
    app = FastAPI()

    async def who(request: Request) -> dict[str, str | None]:
        return {
            "session": request.cookies.get("grafy_session"),
            "csrf": request.headers.get("x-csrf-token"),
            "pat": request.headers.get("authorization"),
        }

    app.add_api_route("/who", who)
    async with (
        asgi_client(app, session=session) as member,
        asgi_client(app, token=SecretStr("example")) as agent,
    ):
        by_session = await member.raw.get("/who")
        by_token = await agent.raw.get("/who")

        assert by_session.json() == {
            "session": "member",
            "csrf": "session-csrf",
            "pat": None,
        }
        assert by_token.json() == {
            "session": None,
            "csrf": None,
            "pat": "Bearer example",
        }
    with pytest.raises(ValueError):
        asgi_client(app, session=session, token=SecretStr("example"))

    from fastapi.responses import JSONResponse

    async def denied() -> JSONResponse:
        return JSONResponse(
            {
                "type": "urn:grafy:error:identity.login_required",
                "title": "Login required",
                "status": 401,
                "detail": "Login needed",
                "instance": "/v1/workspaces",
                "code": "identity.login_required",
                "error_id": "ea463fdc-b71e-43c6-b2e1-1f93a0e91cc1",
            },
            status_code=401,
        )

    app.add_api_route("/v1/workspaces", denied)
    async with asgi_client(app) as anonymous:
        with pytest.raises(AuthenticationError):
            await anonymous.endpoints.workspaces.list_workspaces()
        refusal = await anonymous.raw.get("/v1/workspaces")
        assert error_body(refusal).code == "identity.login_required"
        assert error_body(refusal).detail == "Login needed"
        other = await anonymous.raw.get("/who")
        with pytest.raises(ValueError):
            error_body(other)
