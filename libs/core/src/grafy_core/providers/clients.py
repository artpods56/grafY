"""Pool egress-pinned HTTP clients by provider and event loop.

A scan fans out across hundreds of TIFF windows. One shared connection limit
bounds the pressure from all concurrent scans and lets windows reuse TLS
connections. Each pool belongs to the event loop that opened its connections.
The API closes its pool on shutdown.
"""

from asyncio import AbstractEventLoop, get_running_loop
from collections.abc import Iterator
from contextlib import (
    contextmanager,
)
from typing import Final
from weakref import WeakKeyDictionary

import httpx

from grafy_core.providers.egress import PinnedPublicAddressTransport

# What one provider dials at a time, across every node in every run on this loop.
# Measured on the scoped LiteLLM route with the same 1,000 by 1,000 window: one
# request answers in about 5 seconds, four in about 8, sixteen in 24 to 38 seconds
# with one HTTP 500 among them. The ceiling is the provider's, not the scan's.
MAX_CONNECTIONS_PER_PROVIDER: Final = 4
CONNECT_TIMEOUT_SECONDS: Final = 5.0
_pooled: WeakKeyDictionary[AbstractEventLoop, dict[str, httpx.AsyncClient]] = (
    WeakKeyDictionary()
)
_served: WeakKeyDictionary[AbstractEventLoop, httpx.AsyncClient] = WeakKeyDictionary()


@contextmanager
def serve_client(client: httpx.AsyncClient) -> Iterator[None]:
    """Answer every provider request on this loop with ``client``.

    The suite's stand-in provider is a ``MockTransport``; the pool would pin a real
    address and dial it.
    """

    _served[get_running_loop()] = client
    try:
        yield
    finally:
        _served.pop(get_running_loop(), None)


def provider_client(url: str) -> httpx.AsyncClient:
    """The client this loop uses for ``url``'s provider, created on first use."""

    loop = get_running_loop()
    served = _served.get(loop)
    if served is not None:
        return served
    by_provider = _pooled.setdefault(loop, {})
    key = _provider_key(url)
    client = by_provider.get(key)
    if client is None:
        client = httpx.AsyncClient(
            transport=PinnedPublicAddressTransport(),
            limits=httpx.Limits(
                max_connections=MAX_CONNECTIONS_PER_PROVIDER,
                max_keepalive_connections=MAX_CONNECTIONS_PER_PROVIDER,
            ),
            timeout=httpx.Timeout(CONNECT_TIMEOUT_SECONDS),
            follow_redirects=False,
            trust_env=False,
        )
        by_provider[key] = client
    return client


async def aclose_provider_clients() -> None:
    """Close this loop's pooled clients. The API does this once, at shutdown."""

    for client in _pooled.pop(get_running_loop(), {}).values():
        await client.aclose()


def _provider_key(url: str) -> str:
    """The origin ``url`` belongs to: connections are never shared across one."""

    parsed = httpx.URL(url)
    port = parsed.port
    if port is None:
        return f"{parsed.scheme}://{parsed.host}"
    return f"{parsed.scheme}://{parsed.host}:{port}"
