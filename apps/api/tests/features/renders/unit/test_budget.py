"""Render slot ownership during cancellation."""

import asyncio

import pytest
from grafy_api.features.renders.budget import RenderBudget, RenderSlot


async def test_budget_cancellation_never_becomes_render_error() -> None:
    slots = asyncio.Semaphore(1)
    budget = RenderBudget(slots=slots)
    started = asyncio.Event()
    blocked = asyncio.Event()

    async def work(slot: RenderSlot) -> None:
        started.set()
        await blocked.wait()

    task = asyncio.create_task(budget.guarded(work))
    await started.wait()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert not slots.locked()


async def test_cancelled_draw_holds_its_slot_until_the_worker_finishes() -> None:
    from threading import Event

    started = asyncio.Event()
    finish = Event()
    loop = asyncio.get_running_loop()
    slots = asyncio.Semaphore(1)
    budget = RenderBudget(slots=slots)

    def draw_png() -> bytes:
        _ = loop.call_soon_threadsafe(started.set)
        _ = finish.wait()
        return b"render"

    async def work(slot: RenderSlot) -> bytes:
        return await slot.draw(draw_png)

    task = asyncio.create_task(budget.guarded(work))
    try:
        await started.wait()
        _ = task.cancel()
        with pytest.raises(asyncio.CancelledError):
            _ = await task
        assert slots.locked()
    finally:
        finish.set()
    async with slots:
        assert slots.locked()
