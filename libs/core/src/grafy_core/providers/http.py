"""Bounded provider requests, retry policy and error reporting for OCR."""

from asyncio import sleep
from collections.abc import AsyncIterator, Callable, Mapping
from contextlib import (
    AbstractAsyncContextManager,
    asynccontextmanager,
    suppress,
)
from dataclasses import dataclass
from logging import getLogger
from random import uniform
from typing import Any, Final

import httpx
from pydantic import SecretStr

from grafy_core.domain.run_failures import (
    provider_status_failure,
    provider_unreachable_failure,
)
from grafy_core.providers.egress import EgressRejectedError
from grafy_core.nodes.context import UserFacingNodeError
from grafy_core.providers.clients import CONNECT_TIMEOUT_SECONDS, provider_client

# A scan's workers time out together, at the same ceiling. Without the spread they
# would return together and queue up the same way all over again.
_MAX_BACKOFF_SECONDS: Final = 2.0
_JITTER_SECONDS: Final = 0.25
_RETRYABLE_STATUS: Final = frozenset({429, 500, 502, 503, 504, 529})
_LOGGED_REPLY_BYTES: Final = 8192
_LOGGED_REPLY_CHARACTERS: Final = 1000

logger = getLogger(__name__)


@dataclass(frozen=True, slots=True)
class ProviderRequest:
    """One provider call, the number of tries it is allowed, and its own limits."""

    service: str
    url: str
    payload: Mapping[str, Any]
    api_key: SecretStr
    attempts: int
    timeout_seconds: float
    max_response_bytes: int
    slot: Callable[[], AbstractAsyncContextManager[Any]] | None = None
    extra_headers: tuple[tuple[str, str], ...] = ()
    connection_route: str | None = "LiteLLM"


async def post_json(request: ProviderRequest) -> bytes:
    """POST a JSON body and return the response bytes.

    Both OCR providers failed the same way for the same reason, so both retry here:
    a provider that answers 500 is worth another try and so is one that answers
    late, and the difference between them is only whether a status code arrived.
    """

    client = provider_client(request.url)
    headers = {
        name: value
        for name, value in request.extra_headers
        if name.lower() != "authorization"
    }
    headers["Authorization"] = f"Bearer {request.api_key.get_secret_value()}"
    timeout = httpx.Timeout(request.timeout_seconds, connect=CONNECT_TIMEOUT_SECONDS)
    for attempt in range(request.attempts):
        if attempt:
            await sleep(_backoff_seconds(attempt))
        try:
            async with (
                _gate(request.slot),
                client.stream(
                    "POST",
                    request.url,
                    headers=headers,
                    json=dict(request.payload),
                    timeout=timeout,
                ) as response,
            ):
                if response.status_code == 200:
                    return await _read_limited(request, response)
                if response.status_code not in _RETRYABLE_STATUS or (
                    attempt + 1 >= request.attempts
                ):
                    await _log_refusal(request, response)
                    code, detail = provider_status_failure(
                        response.status_code, provider=request.service
                    )
                    raise UserFacingNodeError(
                        f"{request.service} returned HTTP {response.status_code}",
                        code=code,
                        detail=detail,
                    )
        except EgressRejectedError as exc:
            raise UserFacingNodeError(
                f"{request.service} may not be dialed by this deployment"
            ) from exc
        except httpx.RequestError as exc:
            if attempt + 1 >= request.attempts:
                message = f"Could not reach {request.service}"
                if request.connection_route is not None:
                    message += f" through {request.connection_route}"
                code, detail = provider_unreachable_failure(request.service)
                raise UserFacingNodeError(message, code=code, detail=detail) from exc
    raise AssertionError(f"{request.service} request attempts exhausted")


async def _log_refusal(request: ProviderRequest, response: httpx.Response) -> None:
    """Say in the server log why a provider refused a request.

    Graph users only see the status, because provider replies are not theirs to
    read. The log gets a short excerpt with the API key removed.
    """
    body = bytearray()
    # An unreadable reply must not replace the status the caller is about to report.
    with suppress(httpx.HTTPError):
        async for chunk in response.aiter_bytes():
            body.extend(chunk)
            if len(body) >= _LOGGED_REPLY_BYTES:
                break
    reply = body.decode(errors="replace").replace(
        request.api_key.get_secret_value(), "<redacted>"
    )
    logger.warning(
        "provider_request_refused service=%s status=%s reply=%r",
        request.service,
        response.status_code,
        reply[:_LOGGED_REPLY_CHARACTERS],
    )


async def _read_limited(request: ProviderRequest, response: httpx.Response) -> bytes:
    body = bytearray()
    async for chunk in response.aiter_bytes():
        body.extend(chunk)
        if len(body) > request.max_response_bytes:
            raise UserFacingNodeError(
                f"{request.service} response exceeds the size limit"
            )
    return bytes(body)


@asynccontextmanager
async def _gate(
    slot: Callable[[], AbstractAsyncContextManager[Any]] | None,
) -> AsyncIterator[None]:
    if slot is None:
        yield
        return
    async with slot():
        yield


def _backoff_seconds(attempt: int) -> float:
    """How long to wait before retry number ``attempt``, counting from one."""

    return min(_MAX_BACKOFF_SECONDS, 0.25 * (2 ** (attempt - 1))) + uniform(
        0.0, _JITTER_SECONDS
    )
