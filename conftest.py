"""Classify tests by their location, including package-local suites."""

from __future__ import annotations

from typing import TYPE_CHECKING
import pytest
from grafy_testkit.identity_constants import TEST_COMMAND_HMAC_KEY

if TYPE_CHECKING:
    from grafy_api.shared.settings import Settings


def pytest_collection_modifyitems(
    config: pytest.Config, items: list[pytest.Item]
) -> None:
    for item in items:
        parts = item.path.relative_to(config.rootpath).parts
        category = next(
            (part for part in parts if part in {"architecture", "integration", "e2e"}),
            "unit",
        )
        item.add_marker(getattr(pytest.mark, category))


@pytest.fixture(autouse=True)
def disable_single_api_owner_by_default(
    monkeypatch: pytest.MonkeyPatch,
    request: pytest.FixtureRequest,
) -> None:
    """Unit tests create many short-lived apps; the owner lease is opt-in."""

    if "single_api_owner" in request.keywords:
        return
    monkeypatch.setenv("GRAFY_REQUIRE_SINGLE_API_OWNER", "false")


@pytest.fixture(autouse=True)
def configure_command_hmac_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GRAFY_COMMAND_HMAC_KEY", TEST_COMMAND_HMAC_KEY)
    monkeypatch.setenv("GRAFY_COMMAND_HMAC_KEY_VERSION", "1")


DEFAULT_DATABASE_URL = "sqlite+aiosqlite:///"
DEFAULT_PUBLIC_ORIGIN = "http://testserver"
DEFAULT_IDLE_SECONDS = 1800
DEFAULT_COOKIE_SECURE = False


@pytest.fixture()
def settings() -> Settings:
    from pydantic import SecretStr
    from grafy_api.shared.settings import Settings
    from grafy_shared.config import AppConfig, AuthConfig

    return Settings(
        app=AppConfig(
            public_origin=DEFAULT_PUBLIC_ORIGIN,
            database_url=SecretStr(DEFAULT_DATABASE_URL),
        ),
        auth=AuthConfig(
            auth_cookie_secure=DEFAULT_COOKIE_SECURE,
            auth_session_idle_seconds=DEFAULT_IDLE_SECONDS,
        ),
    )
