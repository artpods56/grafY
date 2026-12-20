"""One owner from the first visible Run row through its last announcement."""

import asyncio
from pathlib import Path
from uuid import UUID

import pytest
from grafy_api.features.runs.contracts import RunRejectedError
from grafy_core.domain.runs import Run, RunStatus, RunTarget
from grafy_core.kernel.project import ProjectDocument
from grafy_testkit.api.run_harness import (
    PROJECT_ID,
    WORKSPACE_ID,
    RunServiceHarness,
    harness,
    main_graph,
)


def _gate_start(
    service: RunServiceHarness, monkeypatch: pytest.MonkeyPatch
) -> tuple[asyncio.Event, asyncio.Event]:
    announcing, release = asyncio.Event(), asyncio.Event()
    started = service.events.run_started

    async def blocked(run: Run) -> None:
        announcing.set()
        await release.wait()
        await started(run)

    monkeypatch.setattr(service.events, "run_started", blocked)
    return announcing, release


async def _cancel(service: RunServiceHarness, run_id: UUID) -> Run:
    return await service.service.cancel(
        workspace_id=WORKSPACE_ID, project_id=PROJECT_ID, run_id=run_id
    )


@pytest.mark.parametrize("cached", [False, True])
async def test_cancel_during_start_waits_for_the_only_finish_writer(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, cached: bool
) -> None:
    service = harness(
        tmp_path, monkeypatch, project=ProjectDocument(graphs=(main_graph(),))
    )
    targets = [RunTarget("value")]
    if cached:
        first = await service.start(targets=targets)
        await service.complete("value", run_id=first.id)
        await service.close()
        service = service.restart()

    announcing, release = _gate_start(service, monkeypatch)
    read = asyncio.Event()
    original_get = service.rows.get

    async def observed_get(
        workspace_id: UUID, project_id: UUID, run_id: UUID
    ) -> Run | None:
        row = await original_get(workspace_id, project_id, run_id)
        read.set()
        return row

    monkeypatch.setattr(service.rows, "get", observed_get)
    starting = asyncio.create_task(service.start(targets=targets))
    try:
        await announcing.wait()
        run_id = service.rows.added[-1]
        cancelling = asyncio.create_task(_cancel(service, run_id))
        await read.wait()
        assert not cancelling.done()
        assert run_id not in service.rows.saved
        release.set()
        started, reply = await asyncio.gather(starting, cancelling)
        expected = RunStatus.SUCCEEDED if cached else RunStatus.CANCELLED
        assert started.id == run_id
        assert reply.status is expected
        assert reply == await original_get(WORKSPACE_ID, PROJECT_ID, run_id)
        assert service.rows.saved.count(run_id) == 1
        assert [kind for kind in service.events.kinds() if kind.startswith("run_")] == [
            "run_started",
            "run_finished",
        ]
    finally:
        release.set()
        await service.close()


async def test_disconnected_start_does_not_abandon_submitted_demand(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path, monkeypatch, project=ProjectDocument(graphs=(main_graph(),))
    )
    announcing, release = _gate_start(service, monkeypatch)
    starting = asyncio.create_task(service.start(targets=[RunTarget("value")]))
    try:
        await announcing.wait()
        run_id = service.rows.added[-1]
        starting.cancel()
        with pytest.raises(asyncio.CancelledError):
            await starting
        release.set()
        finished = await service.complete("value", run_id=run_id)
        assert finished.status is RunStatus.SUCCEEDED
        assert service.rows.saved == [run_id]
        assert service.events.kinds().count("run_started") == 1
    finally:
        release.set()
        await service.close()


async def test_disconnected_cancel_does_not_cancel_the_finish_transaction(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path, monkeypatch, project=ProjectDocument(graphs=(main_graph(),))
    )
    saving, release = asyncio.Event(), asyncio.Event()
    save = service.rows.save

    async def blocked_save(run: Run) -> None:
        saving.set()
        await release.wait()
        await save(run)

    monkeypatch.setattr(service.rows, "save", blocked_save)
    try:
        run = await service.start()
        await service.running("value")
        cancelling = asyncio.create_task(_cancel(service, run.id))
        await saving.wait()
        cancelling.cancel()
        with pytest.raises(asyncio.CancelledError):
            await cancelling
        release.set()
        assert (await service.finished(run.id)).status is RunStatus.CANCELLED
        assert service.rows.saved == [run.id]
    finally:
        release.set()
        await service.close()


async def test_close_during_start_reaps_demand_and_leaves_restart_to_interrupt_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path, monkeypatch, project=ProjectDocument(graphs=(main_graph(),))
    )
    announcing, release = _gate_start(service, monkeypatch)
    closing = asyncio.Event()

    async def close() -> None:
        closing.set()
        await service.close()

    starting = asyncio.create_task(service.start())
    try:
        await announcing.wait()
        await service.running("value")
        shutdown = asyncio.create_task(close())
        await closing.wait()
        assert not shutdown.done()
        release.set()
        run = await starting
        await shutdown
        assert service.runner.cancelled == ["value"]
        assert service.rows.saved == []
        assert "run_finished" not in service.events.kinds()
        with pytest.raises(RunRejectedError, match="closing"):
            await service.start()
        assert service.rows.added == [run.id]
        restart = service.restart()
        try:
            interrupted = await restart.service.recover_after_restart()
            assert [(row.id, row.status) for row in interrupted] == [
                (run.id, RunStatus.INTERRUPTED)
            ]
        finally:
            await restart.close()
    finally:
        release.set()
        await service.close()


async def test_cancel_keeps_the_owner_while_reading_a_stale_row(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path, monkeypatch, project=ProjectDocument(graphs=(main_graph(),))
    )
    reading, release = asyncio.Event(), asyncio.Event()
    original_get = service.rows.get

    async def delayed_get(
        workspace_id: UUID, project_id: UUID, run_id: UUID
    ) -> Run | None:
        row = await original_get(workspace_id, project_id, run_id)
        reading.set()
        await release.wait()
        return row

    monkeypatch.setattr(service.rows, "get", delayed_get)
    try:
        run = await service.start(targets=[RunTarget("value")])
        cancelling = asyncio.create_task(_cancel(service, run.id))
        await reading.wait()
        await service.complete("value", run_id=run.id)
        await service.close()
        release.set()
        assert (await cancelling).status is RunStatus.SUCCEEDED
        assert service.rows.saved == [run.id]
    finally:
        release.set()
        await service.close()
