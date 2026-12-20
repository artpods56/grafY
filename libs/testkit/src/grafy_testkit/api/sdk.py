"""Test transports for grafy_client. The enclosing fixture owns application lifespan."""

from collections.abc import Mapping
from typing import final

import httpx
from grafy_api.features.auth.contracts import CSRF_COOKIE, SESSION_COOKIE, IssuedSession
from grafy_client import GrafyClient
from pydantic import SecretStr
from starlette.testclient import TestClient
from starlette.types import ASGIApp

from grafy_testkit.api._bindings import Calls
from grafy_testkit.api._portal import Portal


def asgi_client(
    app: ASGIApp,
    *,
    session: IssuedSession | None = None,
    token: SecretStr | None = None,
    headers: Mapping[str, str] | None = None,
) -> GrafyClient:
    """Build an isolated async client for one anonymous, session or PAT actor."""
    if session and token:
        raise ValueError("Choose one credential for the actor")
    defaults = dict(headers or {})
    cookies: dict[str, str] = {}
    if session:
        defaults.setdefault("Origin", "https://testserver")
        defaults.setdefault("X-CSRF-Token", session.csrf_value)
        cookies = {
            SESSION_COOKIE: session.cookie_value,
            CSRF_COOKIE: session.csrf_value,
        }
    return GrafyClient(
        base_url="https://testserver",
        transport=httpx.ASGITransport(app=app),
        headers=defaults,
        cookies=cookies,
        token=token,
    )


class RawCalls:
    """Blocking access to the SDK's unchecked HTTP branch."""

    def __init__(self, client: GrafyClient, portal: Portal) -> None:
        self.cookies = client.raw.cookies
        self.request = portal.bind(client.raw.request)
        self.get = portal.bind(client.raw.get)
        self.post = portal.bind(client.raw.post)
        self.put = portal.bind(client.raw.put)
        self.patch = portal.bind(client.raw.patch)
        self.delete = portal.bind(client.raw.delete)


@final
class TestSDK(Calls):
    """Typed REST calls alongside a borrowed browser for HTTP and WebSocket assertions."""

    __test__ = False

    def __init__(self, browser: TestClient) -> None:
        self.browser = browser
        self.client = GrafyClient(
            base_url=str(browser.base_url),
            transport=httpx.ASGITransport(
                app=browser.app, client=("testclient", 50000)
            ),
            headers=dict(browser.headers),
        )
        self.client.raw.cookies.jar = browser.cookies.jar
        portal = Portal(browser.portal)
        self.raw = RawCalls(self.client, portal)
        super().__init__(self.client.endpoints, portal)
        if browser.portal is not None:
            browser.exit_stack.callback(portal.bind(self.client.close))

    def authenticate(self, issued: IssuedSession) -> None:
        self.raw.cookies.set(SESSION_COOKIE, issued.cookie_value)
        self.raw.cookies.set(CSRF_COOKIE, issued.csrf_value)


def sdk(client: TestClient) -> TestSDK:
    return TestSDK(client)
