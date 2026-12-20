"""The single concurrency and wall-clock budget shared by render handlers."""

import asyncio
from collections.abc import Awaitable, Callable
from typing import TypeVar

from grafy_api.features.renders.models import (
    MAX_CONCURRENT_RENDERS,
    MAX_RENDER_PIXELS,
    RENDER_TIMEOUT_SECONDS,
    RETRY_AFTER_SECONDS,
    RenderError,
)

T = TypeVar("T")

#: How long a render waits for a free slot before answering busy (503).
ACQUIRE_TIMEOUT_SECONDS = 0.5


class RenderSlot:
    """Hold capacity until the drawing thread exits, even after a disconnect."""

    def __init__(self, slots: asyncio.Semaphore) -> None:
        self._slots = slots
        self._drawing: asyncio.Task[bytes] | None = None

    async def draw[**P](
        self, render: Callable[P, bytes], *args: P.args, **kwargs: P.kwargs
    ) -> bytes:
        self._drawing = asyncio.create_task(asyncio.to_thread(render, *args, **kwargs))
        return await asyncio.shield(self._drawing)

    def release(self) -> None:
        if self._drawing is None:
            self._slots.release()
        elif self._drawing.done():
            self._finished(self._drawing)
        else:
            self._drawing.add_done_callback(self._finished)

    def _finished(self, drawing: asyncio.Task[bytes]) -> None:
        self._slots.release()
        if not drawing.cancelled():
            # A timed-out caller no longer awaits the drawing result.
            _ = drawing.exception()


class RenderBudget:
    """Bound admission and apply one deadline across resolution and drawing."""

    def __init__(
        self,
        *,
        concurrent_renders: int = MAX_CONCURRENT_RENDERS,
        acquire_timeout: float = ACQUIRE_TIMEOUT_SECONDS,
        timeout: float = RENDER_TIMEOUT_SECONDS,
        slots: asyncio.Semaphore | None = None,
    ) -> None:
        self._slots = (
            slots if slots is not None else asyncio.Semaphore(concurrent_renders)
        )
        self._acquire_timeout = acquire_timeout
        self._timeout = timeout

    async def guarded(self, work: Callable[[RenderSlot], Awaitable[T]]) -> T:
        """Run ``work`` with one render slot and the original render deadline."""
        try:
            await asyncio.wait_for(self._slots.acquire(), timeout=self._acquire_timeout)
        except TimeoutError as exc:
            raise RenderError(
                503, "Render busy; retry later", retry_after=RETRY_AFTER_SECONDS
            ) from exc
        slot = RenderSlot(self._slots)
        try:
            return await asyncio.wait_for(work(slot), timeout=self._timeout)
        except TimeoutError as exc:
            raise RenderError(504, "Render timed out") from exc
        finally:
            slot.release()

    @staticmethod
    def check_pixels(width: int, height: int) -> None:
        if width * height > MAX_RENDER_PIXELS:
            raise RenderError(413, "Render pixel budget exceeded")


__all__ = ["ACQUIRE_TIMEOUT_SECONDS", "RenderBudget", "RenderSlot"]
