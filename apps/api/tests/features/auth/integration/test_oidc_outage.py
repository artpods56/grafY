"""What login start and the callback answer while the provider is unreachable."""

from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass, field
from functools import partial
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
from grafy_api.adapters.oidc import OidcProvider
from grafy_api.bootstrap import application
from grafy_api.features.auth.contracts import OIDC_TRANSACTION_COOKIE
from grafy_api.shared.settings import Settings
from grafy_client.errors import error_body
from grafy_persistence import schema
from grafy_persistence.database import Database
from grafy_testkit.api.app import (
    create_db_url,
    db,
    sdk_with_overrides,
    with_setting_values,
)
from grafy_testkit.api.sdk import TestSDK
from pydantic import SecretStr
from sqlalchemy import select

ISSUER = "https://issuer.example.test"
DISCOVERY = "/.well-known/openid-configuration"
JWKS = "/keys"
TOKEN = "/token"
LOGIN = "/v1/auth/oidc/login"
CALLBACK = "/v1/auth/oidc/callback"
BROWSER = {"accept": "text/html,application/xhtml+xml,*/*;q=0.8"}
PAST_DISCOVERY_WINDOW = 300 + 86400

Answer = Callable[[], httpx.Response]


def unreachable() -> httpx.Response:
    raise httpx.ConnectError("provider unreachable")


def discovery_document() -> httpx.Response:
    return httpx.Response(
        200,
        json={
            "issuer": ISSUER,
            "authorization_endpoint": f"{ISSUER}/authorize",
            "token_endpoint": f"{ISSUER}{TOKEN}",
            "jwks_uri": f"{ISSUER}{JWKS}",
        },
    )


@dataclass
class Provider:
    """The provider's answers per path, and the clock the API's cache reads."""

    answers: dict[str, Answer] = field(
        default_factory=lambda: {DISCOVERY: discovery_document}
    )
    now: float = 1_000.0


@pytest.fixture
def provider(monkeypatch: pytest.MonkeyPatch) -> Provider:
    fake = Provider()
    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        partial(
            httpx.AsyncClient,
            transport=httpx.MockTransport(
                lambda request: fake.answers[request.url.path]()
            ),
        ),
    )
    monkeypatch.setattr(
        application,
        "OidcProvider",
        partial(OidcProvider, clock=lambda: fake.now),
    )
    return fake


@pytest.fixture
async def database(tmp_path: Path) -> AsyncIterator[Database]:
    async with db(create_db_url(tmp_path, "oidc-outage.sqlite3")) as opened:
        yield opened


@pytest.fixture
def app_settings(tmp_path: Path, settings: Settings) -> Settings:
    return with_setting_values(
        settings,
        database_url=SecretStr(create_db_url(tmp_path, "oidc-outage.sqlite3")),
        oidc_issuer=ISSUER,
        oidc_client_id="grafy-client",
        oidc_auth_wrapping_key=SecretStr("outage-test-key"),
        auth_cookie_secure=False,
        auth_dev_login=False,
    )


def start_login(api: TestSDK) -> str:
    """Start one attempt and return its state.

    The transaction cookie is scoped to the public ``/api`` path, which the
    in-process client does not send back by itself.
    """

    started = api.raw.get(LOGIN)
    transaction = started.cookies[OIDC_TRANSACTION_COOKIE]
    api.raw.cookies.clear()
    api.raw.cookies.set(OIDC_TRANSACTION_COOKIE, transaction)
    return parse_qs(urlsplit(started.headers["location"]).query)["state"][0]


async def audited_failures(database: Database) -> list[str | None]:
    async with database.sessions() as session:
        codes = await session.scalars(
            select(schema.security_audit_events.c.error_code).where(
                schema.security_audit_events.c.outcome == "failure"
            )
        )
        return list(codes)


async def test_login_start_without_cached_discovery_is_unavailable(
    provider: Provider, database: Database, app_settings: Settings
) -> None:
    provider.answers[DISCOVERY] = unreachable

    with sdk_with_overrides(settings=app_settings) as api:
        response = api.raw.get(LOGIN)

    body = error_body(response)
    assert response.status_code == 503
    assert response.headers["content-type"] == "application/problem+json"
    assert body.code == "http.service_unavailable"
    assert body.title == "Service unavailable"
    assert body.detail == "Sign-in is temporarily unavailable."
    assert await audited_failures(database) == ["provider_discovery_unavailable"]


async def test_a_browser_gets_a_page_instead_of_problem_json(
    provider: Provider, database: Database, app_settings: Settings
) -> None:
    provider.answers[DISCOVERY] = unreachable

    with sdk_with_overrides(settings=app_settings) as api:
        response = api.raw.get(
            LOGIN, params={"return_path": "/sentinel"}, headers=BROWSER
        )

    assert response.status_code == 503
    assert response.headers["content-type"].startswith("text/html")
    assert response.headers["cache-control"] == "no-store"
    assert "Sign-in is temporarily unavailable." in response.text
    assert '<a href="">Try again</a>' in response.text
    assert "sentinel" not in response.text


async def test_login_start_keeps_redirecting_through_a_short_outage(
    provider: Provider, database: Database, app_settings: Settings
) -> None:
    with sdk_with_overrides(settings=app_settings) as api:
        api.raw.get(LOGIN)
        provider.answers[DISCOVERY] = unreachable
        provider.now += 600

        response = api.raw.get(LOGIN)

    assert response.status_code == 307
    assert response.headers["location"].startswith(f"{ISSUER}/authorize?")


async def test_login_start_past_the_stale_window_is_unavailable(
    provider: Provider, database: Database, app_settings: Settings
) -> None:
    with sdk_with_overrides(settings=app_settings) as api:
        api.raw.get(LOGIN)
        provider.answers[DISCOVERY] = unreachable
        provider.now += PAST_DISCOVERY_WINDOW

        response = api.raw.get(LOGIN)

    assert response.status_code == 503


@pytest.mark.parametrize(
    ("answers", "age", "audit_code"),
    [
        ({TOKEN: unreachable}, 0, "provider_token_endpoint_unavailable"),
        (
            {TOKEN: lambda: httpx.Response(502)},
            0,
            "provider_token_endpoint_unavailable",
        ),
        (
            {TOKEN: lambda: httpx.Response(200, text="<html>maintenance</html>")},
            0,
            "invalid_token_response",
        ),
        (
            {
                TOKEN: lambda: httpx.Response(200, json={"id_token": "opaque"}),
                JWKS: unreachable,
            },
            0,
            "provider_keys_unavailable",
        ),
        (
            {DISCOVERY: unreachable},
            PAST_DISCOVERY_WINDOW,
            "provider_discovery_unavailable",
        ),
    ],
    ids=["token-unreachable", "token-502", "token-html", "keys", "discovery"],
)
async def test_callback_during_a_provider_outage_is_unavailable(
    provider: Provider,
    database: Database,
    app_settings: Settings,
    answers: dict[str, Answer],
    age: int,
    audit_code: str,
) -> None:
    with sdk_with_overrides(settings=app_settings) as api:
        state = start_login(api)
        provider.answers.update(answers)
        provider.now += age

        response = api.raw.get(CALLBACK, params={"state": state, "code": "code"})

    body = error_body(response)
    assert response.status_code == 503
    assert body.code == "http.service_unavailable"
    assert body.detail == "Sign-in is temporarily unavailable."
    assert OIDC_TRANSACTION_COOKIE in response.headers["set-cookie"]
    assert await audited_failures(database) == [audit_code]


async def test_a_browser_callback_outage_sends_the_person_back_to_the_app(
    provider: Provider, database: Database, app_settings: Settings
) -> None:
    provider.answers[TOKEN] = unreachable

    with sdk_with_overrides(settings=app_settings) as api:
        state = start_login(api)
        response = api.raw.get(
            CALLBACK, params={"state": state, "code": "code"}, headers=BROWSER
        )

    assert response.status_code == 503
    assert response.headers["content-type"].startswith("text/html")
    assert '<a href="/">Back to Grafy</a>' in response.text
    assert OIDC_TRANSACTION_COOKIE in response.headers["set-cookie"]


@pytest.mark.parametrize(
    ("sent_state", "audit_code"),
    [
        ("wrong-state", "invalid_state"),
        (None, "provider_token_validation_failed"),
    ],
    ids=["wrong-state", "refused-code"],
)
async def test_a_rejected_callback_stays_a_bad_request(
    provider: Provider,
    database: Database,
    app_settings: Settings,
    sent_state: str | None,
    audit_code: str,
) -> None:
    provider.answers[TOKEN] = lambda: httpx.Response(400)

    with sdk_with_overrides(settings=app_settings) as api:
        state = start_login(api)
        response = api.raw.get(
            CALLBACK,
            params={"state": sent_state or state, "code": "code"},
            headers=BROWSER,
        )

    body = error_body(response)
    assert response.status_code == 400
    assert body.code == "http.bad_request"
    assert body.detail == "OIDC callback failed"
    assert await audited_failures(database) == [audit_code]
