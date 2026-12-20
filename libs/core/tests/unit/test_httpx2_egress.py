"""Both SDKs using HTTPX2 get the same connection retry policy as HTTPX."""

import httpx2
import pytest

from grafy_core.providers import egress


@pytest.mark.parametrize(
    "error", [httpx2.ConnectError, httpx2.ConnectTimeout, httpx2.ReadTimeout]
)
async def test_only_connect_failures_try_the_next_validated_address(
    monkeypatch: pytest.MonkeyPatch, error: type[httpx2.TransportError]
) -> None:
    seen: list[tuple[str, str, object]] = []

    async def resolve(host: str, port: int, **kwargs: object) -> tuple[str, ...]:
        assert (host, port) == ("models.example", 8443)
        return ("8.8.8.8", "8.8.4.4")

    async def respond(request: httpx2.Request) -> httpx2.Response:
        seen.append(
            (
                request.url.host,
                request.headers["host"],
                request.extensions["sni_hostname"],
            )
        )
        if len(seen) == 1:
            raise error("simulated failure")
        return httpx2.Response(200)

    monkeypatch.setattr(egress, "resolved_dial_addresses", resolve)
    transport = egress.EgressPinnedHttpx2Transport(
        transport=httpx2.MockTransport(respond)
    )
    async with httpx2.AsyncClient(transport=transport) as client:
        url = "https://models.example:8443/v1"
        if error is httpx2.ReadTimeout:
            with pytest.raises(httpx2.ReadTimeout):
                await client.get(url)
            addresses = ["8.8.8.8"]
        else:
            assert (await client.get(url)).status_code == 200
            addresses = ["8.8.8.8", "8.8.4.4"]
    assert seen == [
        (address, "models.example:8443", "models.example") for address in addresses
    ]
