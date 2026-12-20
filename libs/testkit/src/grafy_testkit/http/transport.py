"""A scripted HTTPX transport for tests of outbound HTTP clients."""

from collections import deque
from collections.abc import Callable

import httpx

type Reply = (
    httpx.Response | httpx.RequestError | Callable[[httpx.Request], httpx.Response]
)


class FakeTransport(httpx.AsyncBaseTransport):
    def __init__(self, *responses: Reply) -> None:
        self.replies = deque(responses)
        self.calls: list[httpx.Request] = []
        self.closed = False

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        self.calls.append(request)
        if not self.replies:
            raise AssertionError(
                f"Unexpected {request.method} request #{len(self.calls)}"
            )
        reply = self.replies.popleft()
        await request.aread()
        if isinstance(reply, httpx.RequestError):
            raise reply
        if callable(reply):
            return reply(request)
        return reply

    async def aclose(self) -> None:
        self.closed = True
