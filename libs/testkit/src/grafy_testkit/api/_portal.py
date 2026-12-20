"""Run typed SDK calls on the event loop that owns the test app's lifespan."""

from collections.abc import Awaitable, Callable
from functools import partial

from anyio.from_thread import BlockingPortal, start_blocking_portal


class Portal:
    def __init__(self, portal: BlockingPortal | None) -> None:
        self._portal = portal

    def bind[**P, T](self, method: Callable[P, Awaitable[T]]) -> Callable[P, T]:
        def invoke(*args: P.args, **kwargs: P.kwargs) -> T:
            call = partial(method, *args, **kwargs)
            if self._portal is not None:
                return self._portal.call(call)
            # A bare TestClient can also be used for apps with no lifespan.
            with start_blocking_portal() as portal:
                return portal.call(call)

        return invoke
