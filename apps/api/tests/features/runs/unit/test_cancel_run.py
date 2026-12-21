"""Cancelling a Run withdraws its demand while preserving work other Runs need."""

from pathlib import Path
from uuid import UUID

import pytest
from grafy_api.features.runs.contracts import RunNotFoundError
from grafy_core.domain.runs import Run, RunStatus, RunTarget
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.project import ProjectDocument
from grafy_testkit.api.run_harness import (
    OTHER_WORKSPACE_ID,
    PROJECT_ID,
    WORKSPACE_ID,
    graph,
    harness,
    main_graph,
    value_node,
)

from apps.api.tests.features.runs.unit.run_support import GRAPH, fingerprint_of


async def test_cancelling_one_run_keeps_the_computation_another_run_still_needs(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path,
        monkeypatch,
        project=ProjectDocument(
            graphs=(
                graph(
                    GRAPH,
                    # Two nodes that compute different things: two Run demands over one
                    # of them, and a second one only the first Run needs.
                    [value_node("only_a", value=1), value_node("shared", value=2)],
                ),
            )
        ),
    )

    shared_target = RunTarget("shared")
    both = await service.start(targets=[RunTarget("only_a"), shared_target])
    await service.started()
    shared_only = await service.start(targets=[shared_target])
    await service.started()
    await service.running("only_a", "shared")
    # The second Run joined the computation already running rather than starting a
    # second attempt at the same fingerprint.
    assert service.runner.calls == ["only_a", "shared"]

    cancelled = await service.service.cancel(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        run_id=both.id,
    )

    assert cancelled.status is RunStatus.CANCELLED
    assert cancelled.finished_at is not None
    # The computation only this Run demanded went with the demand; the one the
    # other Run still needs is untouched and still running.
    assert service.runner.cancelled == ["only_a"]
    assert service.runner.calls == ["only_a", "shared"]
    assert (await service.finished(both.id)).status is RunStatus.CANCELLED

    finished = await service.complete("shared", run_id=shared_only.id)

    assert finished.id == shared_only.id
    assert finished.status is RunStatus.SUCCEEDED
    pointer = await service.store.get_pointer(
        InstanceKey(
            project_id=str(PROJECT_ID), graph_id=GRAPH, call_path=(), node_id="shared"
        )
    )
    assert pointer is not None
    assert pointer.last_result_fingerprint == fingerprint_of(service, "shared")
    await service.close()


async def test_cancelling_a_finished_run_changes_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path, monkeypatch, project=ProjectDocument(graphs=(main_graph(),))
    )
    run = await service.start(targets=[RunTarget("value")])
    await service.started()
    await service.complete("value")

    again = await service.service.cancel(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        run_id=run.id,
    )

    assert again.status is RunStatus.SUCCEEDED
    assert service.events.kinds().count("run_finished") == 1
    assert service.runner.cancelled == []
    await service.close()


async def test_a_run_that_was_never_started_cannot_be_cancelled_or_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path, monkeypatch, project=ProjectDocument(graphs=(main_graph(),))
    )

    for read in (
        service.service.get_run(
            workspace_id=WORKSPACE_ID, project_id=PROJECT_ID, run_id=PROJECT_ID
        ),
        service.service.cancel(
            workspace_id=WORKSPACE_ID, project_id=PROJECT_ID, run_id=PROJECT_ID
        ),
    ):
        with pytest.raises(RunNotFoundError):
            await read

    with pytest.raises(RunNotFoundError):
        await service.service.get_run(
            workspace_id=OTHER_WORKSPACE_ID,
            project_id=PROJECT_ID,
            run_id=PROJECT_ID,
        )
    await service.close()


async def test_concurrent_cancels_finish_and_announce_the_run_once(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import asyncio

    service = harness(
        tmp_path, monkeypatch, project=ProjectDocument(graphs=(main_graph(),))
    )
    run = await service.start()
    await service.running("value")
    saving = asyncio.Event()
    second_read = asyncio.Event()
    release_save = asyncio.Event()
    original_save = service.rows.save
    original_get = service.rows.get

    async def blocked_save(row: Run) -> None:
        saving.set()
        await release_save.wait()
        await original_save(row)

    async def observed_get(
        workspace_id: UUID, project_id: UUID, run_id: UUID
    ) -> Run | None:
        if saving.is_set():
            second_read.set()
        return await original_get(workspace_id, project_id, run_id)

    monkeypatch.setattr(service.rows, "save", blocked_save)
    monkeypatch.setattr(service.rows, "get", observed_get)
    first = asyncio.create_task(
        service.service.cancel(
            workspace_id=WORKSPACE_ID, project_id=PROJECT_ID, run_id=run.id
        )
    )
    await saving.wait()
    second = asyncio.create_task(
        service.service.cancel(
            workspace_id=WORKSPACE_ID, project_id=PROJECT_ID, run_id=run.id
        )
    )
    await second_read.wait()
    release_save.set()
    replies = await asyncio.gather(first, second)
    assert [reply.status for reply in replies] == [
        RunStatus.CANCELLED,
        RunStatus.CANCELLED,
    ]
    assert service.rows.saved == [run.id]
    assert service.events.kinds().count("run_finished") == 1
    await service.close()
