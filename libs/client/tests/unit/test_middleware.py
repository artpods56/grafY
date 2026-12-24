"""Exercise the actual SDK pipeline against a deterministic HTTP boundary."""

import httpx
import pytest
from grafy_client import GrafyClient, GrafyClientError
from grafy_client.errors import (
    AuthenticationError,
    AuthorizationError,
    ConflictError,
    NotFoundError,
    RequestValidationError,
    ServerError,
    TransportError,
    error_body,
)
from grafy_testkit.http.transport import FakeTransport
from pydantic import SecretStr


@pytest.mark.parametrize(
    ("status", "error"),
    [
        (401, AuthenticationError),
        (403, AuthorizationError),
        (404, NotFoundError),
        (409, ConflictError),
        (422, RequestValidationError),
        (503, ServerError),
    ],
)
async def test_checked_and_raw_share_pat_but_only_checked_raises(
    status: int, error: type[GrafyClientError], transport: FakeTransport
) -> None:
    problem = {
        "type": "urn:grafy:error:test.rejected",
        "title": "Request rejected",
        "status": status,
        "detail": "Rejected test-pat",
        "instance": "/api/v1/workspaces",
        "code": "test.rejected",
        "error_id": "4823199f-7f6a-4f23-a1fe-af61086cdd54",
    }
    transport.replies.extend(
        httpx.Response(
            status,
            json=problem,
            headers={"X-Request-ID": "trace"},
        )
        for _ in range(2)
    )
    async with GrafyClient(
        base_url="https://grafy.test/api",
        token=SecretStr("test-pat"),
        transport=transport,
    ) as client:
        with pytest.raises(error) as caught:
            await client.workspaces.list()
        assert caught.value.status_code == status
        assert caught.value.request_id == "trace"
        assert caught.value.detail == "Rejected <redacted>"
        raw = await client.raw.get("/v1/workspaces")
        assert raw.status_code == status
        assert raw.json() == problem
        assert error_body(raw).status == status
    assert transport.closed
    assert len(transport.calls) == 2
    for request in transport.calls:
        assert request.url.path == "/api/v1/workspaces"
        assert request.headers["authorization"] == "Bearer test-pat"


async def test_raw_supports_malformed_bodies_and_explicit_auth_header(
    client: GrafyClient,
    transport: FakeTransport,
) -> None:
    transport.replies.append(httpx.Response(422))

    response = await client.raw.post(
        "/v1/workspaces", content=b"{", headers={"authorization": "Bearer bad"}
    )

    assert response.status_code == 422
    assert transport.calls[0].content == b"{"
    assert transport.calls[0].headers["authorization"] == "Bearer bad"


async def test_cookies_cross_the_checked_raw_boundary_and_are_redacted(
    transport: FakeTransport,
) -> None:
    transport.replies.extend(
        [
            httpx.Response(
                200, headers={"set-cookie": "grafy_session=private-session; Path=/"}
            ),
            httpx.Response(403, text="private-session expired"),
        ]
    )

    async with GrafyClient(
        base_url="https://grafy.test",
        transport=transport,
        headers={"X-CSRF-Token": "test-csrf"},
    ) as client:
        await client.raw.get("/login")
        with pytest.raises(AuthorizationError, match="<redacted> expired"):
            await client.workspaces.list()
    assert transport.calls[1].headers["cookie"] == "grafy_session=private-session"
    assert transport.calls[1].headers["x-csrf-token"] == "test-csrf"
    assert "authorization" not in transport.calls[1].headers


async def test_raw_cannot_leak_credentials_to_another_origin(
    client: GrafyClient,
    transport: FakeTransport,
) -> None:
    for path in (
        "https://other.test/x",
        "https://grafy.test:9000/x",
        "http://grafy.test/x",
    ):
        with pytest.raises(GrafyClientError, match="origin"):
            await client.raw.get(path)

    assert not transport.calls


async def test_failed_transport_is_not_replayed(
    client: GrafyClient,
    transport: FakeTransport,
) -> None:
    transport.replies.append(httpx.ConnectTimeout("private connection details"))

    with pytest.raises(TransportError) as caught:
        await client.workspaces.list()

    assert "private" not in str(caught.value)
    assert len(transport.calls) == 1
