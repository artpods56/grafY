"""Progress frames for a mapped node execution."""

import asyncio
from collections.abc import Callable
from typing import Final

from grafy_core.nodes.context import MAP_ITEMS_PROGRESS_UNIT
from grafy_core.nodes import NodeExecutionContext

#: The shortest gap between two items counts of one mapped step: at most four
#: frames a second.
ITEMS_PROGRESS_INTERVAL_SECONDS: Final = 0.25


class ItemsProgress:
    """A mapped step's own count of finished items, at most one frame per interval.

    A frame held back by the interval goes out when the interval ends, so the
    count a client shows is never more than one interval behind.
    """

    def __init__(
        self,
        context: NodeExecutionContext,
        *,
        total: int,
        interval: float,
        clock: Callable[[], float],
        already_finished: int = 0,
    ) -> None:
        self._context = context
        self._total = total
        self._interval = interval
        self._clock = clock
        self._finished = already_finished
        self._sent: int | None = None
        self._sent_at: float | None = None
        self._pending: asyncio.Task[None] | None = None

    async def start(self) -> None:
        await self._send()

    async def finished_one(self) -> None:
        self._finished += 1
        if self._sent_at is None:
            await self._send()
            return
        wait = self._sent_at + self._interval - self._clock()
        if wait <= 0:
            await self._send()
            return
        if self._pending is None:
            self._pending = asyncio.create_task(
                self._send_after(wait),
                name="grafy-map-items-progress",
            )

    async def finish(self) -> None:
        """Send the last count now, whatever the interval says."""

        self.stop()
        await self._send()

    def stop(self) -> None:
        if self._pending is not None:
            _ = self._pending.cancel()
            self._pending = None

    async def _send_after(self, wait: float) -> None:
        await asyncio.sleep(wait)
        self._pending = None
        await self._send()

    async def _send(self) -> None:
        if self._sent == self._finished:
            return
        self._sent = self._finished
        self._sent_at = self._clock()
        await self._context.progress(
            MAP_ITEMS_PROGRESS_UNIT,
            current=self._finished,
            total=self._total,
            unit=MAP_ITEMS_PROGRESS_UNIT,
        )


__all__ = ["ITEMS_PROGRESS_INTERVAL_SECONDS", "ItemsProgress"]
