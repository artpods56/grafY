"""Single API owner configuration and exclusive lease."""

from pathlib import Path

import pytest
from grafy_api.bootstrap.single_owner import ApiOwnerLease, assert_single_http_worker
from grafy_shared.config import AppConfig

pytestmark = pytest.mark.single_api_owner


def test_require_single_api_owner_defaults_true(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("GRAFY_REQUIRE_SINGLE_API_OWNER", raising=False)
    assert AppConfig(_env_file=None).require_single_api_owner is True  # pyright: ignore[reportCallIssue]


def test_assert_single_http_worker_rejects_multi_worker_env(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("WEB_CONCURRENCY", "2")
    with pytest.raises(RuntimeError, match="exactly one API HTTP worker"):
        assert_single_http_worker()


def test_api_owner_lease_rejects_second_holder(tmp_path: Path) -> None:
    lock_path = tmp_path / ".grafy-api-owner.lock"
    first = ApiOwnerLease(lock_path)
    first.acquire()
    try:
        second = ApiOwnerLease(lock_path)
        with pytest.raises(RuntimeError, match="Another Grafy API owner"):
            second.acquire()
    finally:
        first.release()
