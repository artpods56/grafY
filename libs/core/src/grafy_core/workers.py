"""Keep borrowed streams and staging directories alive until their worker exits."""

import asyncio
from collections.abc import Coroutine
from threading import Event
from typing import Any


async def await_completion[T](
    work: Coroutine[Any, Any, T], *, cancel_event: Event | None = None
) -> T:
    """Defer cancellation until work stops, even if the caller is cancelled again."""
    task = asyncio.create_task(work)
    # wait() shields the task without logging late exceptions from a cancelled
    # shield() future. Those exceptions can contain untrusted output values.
    try:
        await asyncio.wait((task,))
    except asyncio.CancelledError:
        if cancel_event is not None:
            cancel_event.set()
        while not task.done():
            try:
                await asyncio.wait((task,))
            except asyncio.CancelledError:
                continue
        if not task.cancelled():
            task.exception()
        raise
    return task.result()
