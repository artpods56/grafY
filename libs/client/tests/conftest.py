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


@pytest.fixture
def validation_problem() -> dict[str, object]:
    return {
        "type": "urn:grafy:error:request.validation_failed",
        "title": "Request validation failed",
        "status": 422,
        "detail": "Invalid request",
        "instance": "/v1/workspaces",
        "code": "request.validation_failed",
        "error_id": "ea463fdc-b71e-43c6-b2e1-1f93a0e91cc1",
    }
