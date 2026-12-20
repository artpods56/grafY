from collections.abc import AsyncIterator

import pytest
from grafy_client import GrafyClient
from grafy_testkit.http.transport import FakeTransport
from pydantic import SecretStr


@pytest.fixture
def transport() -> FakeTransport:
    return FakeTransport()


@pytest.fixture
async def client(transport: FakeTransport) -> AsyncIterator[GrafyClient]:
    async with GrafyClient(
        base_url="https://grafy.test",
        token=SecretStr("nrt_live_secret"),
        transport=transport,
    ) as sdk:
        yield sdk
