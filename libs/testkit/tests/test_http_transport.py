import httpx
import pytest
from grafy_testkit.http.transport import FakeTransport


async def test_unexpected_request_reports_its_position_without_leaking_the_url() -> (
    None
):
    transport = FakeTransport(httpx.Response(204))
    async with httpx.AsyncClient(
        transport=transport, base_url="https://test.local"
    ) as client:
        await client.get("/first")

        with pytest.raises(AssertionError) as caught:
            await client.put("/upload?signature=private")

    assert str(caught.value) == "Unexpected PUT request #2"
    assert [request.method for request in transport.calls] == ["GET", "PUT"]
