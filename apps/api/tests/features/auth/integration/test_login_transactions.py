"""Login state is single use even if the provider fails after the commit."""

import asyncio
from types import TracebackType
from typing import override
from urllib.parse import parse_qs, urlsplit
from uuid import UUID, uuid4

import httpx
import pytest
from grafy_api.features.auth.dependencies import AuthService
from grafy_api.ports.oidc import OidcProtocolError, ProviderMetadata
from grafy_core.application.identity import IdentityService
from grafy_persistence.database import Database
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork
from grafy_shared.config import AuthConfig
from grafy_testkit.fakes.transactions import active_uows
from grafy_testkit.persistence.database import database as _database_fixture
from pydantic import SecretStr

database = _database_fixture


class ObservedUnitOfWork(SqlAlchemyUnitOfWork):
    @override
    async def __aenter__(self) -> SqlAlchemyUnitOfWork:
        uow = await super().__aenter__()
        self._token = active_uows.set(active_uows.get() + 1)
        return uow

    @override
    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        traceback: TracebackType | None,
    ) -> None:
        try:
            await super().__aexit__(exc_type, exc, traceback)
        finally:
            active_uows.reset(self._token)


class FailingIssuer:
    def __init__(self, database: Database, transaction_id: UUID) -> None:
        self.database = database
        self.transaction_id = transaction_id
        self.exchanges = 0

    async def discover(self) -> ProviderMetadata:
        assert active_uows.get() == 0
        return ProviderMetadata(
            issuer="https://issuer.example.test",
            authorization_endpoint="https://issuer.example.test/authorize",
            token_endpoint="https://issuer.example.test/token",
            jwks_uri="https://issuer.example.test/keys",
        )

    async def exchange_code(
        self, *, code: str, verifier: str, nonce_digest: bytes
    ) -> dict[str, object]:
        assert active_uows.get() == 0
        self.exchanges += 1
        async with SqlAlchemyUnitOfWork(self.database.sessions) as uow:
            attempt = await uow.identity.get_login_transaction(self.transaction_id)
            assert attempt is not None and attempt.is_consumed
        raise httpx.ConnectError("unavailable issuer")


async def _start(database: Database) -> tuple[AuthService, FailingIssuer, str]:
    def uow_factory() -> ObservedUnitOfWork:
        return ObservedUnitOfWork(database.sessions)

    issuer = FailingIssuer(database, uuid4())

    def provider_factory(auth: AuthConfig, *, callback_url: str) -> FailingIssuer:
        return issuer

    service = AuthService(
        auth=AuthConfig(
            _env_file=None,  # pyright: ignore[reportCallIssue]
            oidc_issuer="https://issuer.example.test",
            oidc_client_id="grafy-client",
            oidc_auth_wrapping_key=SecretStr("test-wrapping-key"),
        ),
        public_origin="https://app.example.test",
        provider_factory=provider_factory,
        unit_of_work_factory=uow_factory,
        identity_service=IdentityService(uow_factory),
    )
    url, transaction_id = await service.start_login(
        return_path="/projects", transaction_id=issuer.transaction_id
    )
    assert transaction_id == issuer.transaction_id
    return service, issuer, parse_qs(urlsplit(url).query)["state"][0]


async def test_concurrent_callbacks_spend_one_attempt_before_failed_exchange(
    database: Database,
) -> None:
    service, issuer, state = await _start(database)

    async def callback() -> OidcProtocolError:
        with pytest.raises(OidcProtocolError) as failure:
            await service.callback(
                transaction_id_value=str(issuer.transaction_id),
                state=state,
                code="code",
                error=None,
            )
        return failure.value

    errors = await asyncio.gather(callback(), callback())
    assert {(failure.code, failure.transaction_consumed) for failure in errors} == {
        ("provider_token_validation_failed", True),
        ("invalid_login_transaction", False),
    }
    assert issuer.exchanges == 1


@pytest.mark.parametrize(
    ("state", "code", "error", "reason"),
    [
        ("wrong-state", "code", None, "invalid_state"),
        ("wrong-state", None, "access_denied", "invalid_state"),
        (None, None, "access_denied", "provider_callback_failed"),
    ],
)
async def test_rejected_callbacks_spend_the_attempt_without_exchanging(
    database: Database,
    state: str | None,
    code: str | None,
    error: str | None,
    reason: str,
) -> None:
    service, issuer, correct_state = await _start(database)
    transaction = str(issuer.transaction_id)
    with pytest.raises(OidcProtocolError) as rejection:
        await service.callback(
            transaction_id_value=transaction, state=state, code=code, error=error
        )
    assert rejection.value.code == reason
    assert rejection.value.transaction_consumed

    with pytest.raises(OidcProtocolError) as replay:
        await service.callback(
            transaction_id_value=transaction,
            state=correct_state,
            code="new-code",
            error=None,
        )
    assert replay.value.code == "invalid_login_transaction"
    assert not replay.value.transaction_consumed
    assert issuer.exchanges == 0


async def test_failed_consumption_commit_prevents_exchange_and_allows_retry(
    database: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    service, issuer, state = await _start(database)

    async def fail_commit(_uow: ObservedUnitOfWork) -> None:
        raise RuntimeError("commit failed")

    with monkeypatch.context() as patched:
        patched.setattr(ObservedUnitOfWork, "commit", fail_commit)
        with pytest.raises(RuntimeError, match="commit failed"):
            await service.callback(
                transaction_id_value=str(issuer.transaction_id),
                state=state,
                code="code",
                error=None,
            )
    assert issuer.exchanges == 0
    with pytest.raises(OidcProtocolError) as retry:
        await service.callback(
            transaction_id_value=str(issuer.transaction_id),
            state=state,
            code="code",
            error=None,
        )
    assert retry.value.code == "provider_token_validation_failed"
    assert retry.value.transaction_consumed
    assert issuer.exchanges == 1
