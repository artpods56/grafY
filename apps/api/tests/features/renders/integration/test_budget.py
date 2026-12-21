"""Render service concurrency, deadlines and cancellation."""

import asyncio
from pathlib import Path

import pytest
from grafy_api.features.renders.models import RenderError
from grafy_api.features.renders.resolution.service import RenderResolution

from apps.api.tests.features.renders.integration.render_support import make_service
from apps.api.tests.features.renders.render_documents import (
    GRAPH_ID,
    OWNER_ACCESS,
    PROJECT_ID,
)


async def test_busy_semaphore_raises_503_with_retry_after(tmp_path: Path) -> None:
    slots = asyncio.Semaphore(1)
    harness = make_service(tmp_path, acquire_timeout=0.0, slots=slots)
    await slots.acquire()
    with pytest.raises(RenderError) as error:
        await harness.service.render_canvas(
            access=OWNER_ACCESS,
            project_id=PROJECT_ID,
            graph_id=GRAPH_ID,
            document=harness.document,
            width=320,
            height=256,
        )
    assert error.value.status_code == 503
    assert error.value.retry_after == "2"
    slots.release()


async def test_render_timeout_raises_504(tmp_path: Path) -> None:
    harness = make_service(tmp_path, timeout=0.0)
    with pytest.raises(RenderError) as error:
        await harness.service.render_canvas(
            access=OWNER_ACCESS,
            project_id=PROJECT_ID,
            graph_id=GRAPH_ID,
            document=harness.document,
            width=320,
            height=256,
        )
    assert error.value.status_code == 504


async def test_cancellation_propagates_and_releases_shared_slot(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    slots = asyncio.Semaphore(1)
    harness = make_service(tmp_path, slots=slots)
    started = asyncio.Event()
    blocked = asyncio.Event()

    async def blocking_canvas_spec(*args: object, **kwargs: object) -> None:
        started.set()
        await blocked.wait()

    monkeypatch.setattr(
        RenderResolution,
        "canvas_spec",
        blocking_canvas_spec,
    )
    task = asyncio.create_task(
        harness.service.render_canvas(
            access=OWNER_ACCESS,
            project_id=PROJECT_ID,
            graph_id=GRAPH_ID,
            document=harness.document,
            width=320,
            height=256,
        )
    )
    await started.wait()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert not slots.locked()
