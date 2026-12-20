"""Exercise the actual SDK pipeline against a deterministic HTTP boundary."""

from collections import deque

import httpx
import pytest
from pydantic import SecretStr

from grafy_client import GrafyClient, GrafyClientError
from grafy_client.errors import (
    AuthenticationError,
    AuthorizationError,
    ConflictError,
    NotFoundError,
    RequestValidationError,
    ServerError,
    TransportError,
)


class FakeTransport(httpx.AsyncBaseTransport):
    def __init__(self, *responses: httpx.Response | httpx.RequestError) -> None:
        self.replies = deque(responses)
        self.calls: list[httpx.Request] = []
        self.closed = False

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        self.calls.append(request)
        reply = self.replies.popleft()
        if isinstance(reply, httpx.RequestError):
            raise reply
        return reply

    async def aclose(self) -> None:
        self.closed = True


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
    status: int, error: type[GrafyClientError]
) -> None:
    def failure() -> httpx.Response:
        return httpx.Response(
            status,
            json={"detail": "Rejected test-pat"},
            headers={"X-Request-ID": "trace"},
        )

    fake = FakeTransport(failure(), failure())
    async with GrafyClient(
        base_url="https://grafy.test/api", token=SecretStr("test-pat"), transport=fake
    ) as client:
        with pytest.raises(error) as caught:
            await client.workspaces.list()
        assert caught.value.status_code == status
        assert caught.value.request_id == "trace"
        assert caught.value.detail == "Rejected <redacted>"
        raw = await client.raw.get("/v1/workspaces")
        assert raw.status_code == status
        assert raw.json() == {"detail": "Rejected test-pat"}
    assert fake.closed
    assert len(fake.calls) == 2
    for request in fake.calls:
        assert request.url.path == "/api/v1/workspaces"
        assert request.headers["authorization"] == "Bearer test-pat"


async def test_raw_supports_malformed_bodies_and_explicit_auth_header() -> None:
    fake = FakeTransport(httpx.Response(422))
    async with GrafyClient(
        base_url="https://grafy.test", token=SecretStr("valid"), transport=fake
    ) as client:
        response = await client.raw.post(
            "/v1/workspaces", content=b"{", headers={"authorization": "Bearer bad"}
        )
    assert response.status_code == 422
    assert fake.calls[0].content == b"{"
    assert fake.calls[0].headers["authorization"] == "Bearer bad"


async def test_cookies_cross_the_checked_raw_boundary_and_are_redacted() -> None:
    fake = FakeTransport(
        httpx.Response(
            200, headers={"set-cookie": "grafy_session=private-session; Path=/"}
        ),
        httpx.Response(403, text="private-session expired"),
    )
    async with GrafyClient(
        base_url="https://grafy.test",
        transport=fake,
        headers={"X-CSRF-Token": "test-csrf"},
    ) as client:
        await client.raw.get("/login")
        with pytest.raises(AuthorizationError, match="<redacted> expired"):
            await client.workspaces.list()
    assert fake.calls[1].headers["cookie"] == "grafy_session=private-session"
    assert fake.calls[1].headers["x-csrf-token"] == "test-csrf"
    assert "authorization" not in fake.calls[1].headers


async def test_raw_cannot_leak_credentials_to_another_origin() -> None:
    fake = FakeTransport()
    async with GrafyClient(
        base_url="https://grafy.test", transport=fake, token=SecretStr("test-pat")
    ) as client:
        for path in (
            "https://other.test/x",
            "https://grafy.test:9000/x",
            "http://grafy.test/x",
        ):
            with pytest.raises(GrafyClientError, match="origin"):
                await client.raw.get(path)
    assert not fake.calls


async def test_failed_transport_is_not_replayed() -> None:
    fake = FakeTransport(httpx.ConnectTimeout("private connection details"))
    async with GrafyClient(base_url="https://grafy.test", transport=fake) as client:
        with pytest.raises(TransportError) as caught:
            await client.workspaces.list()
        assert "private" not in str(caught.value)
    assert len(fake.calls) == 1
