"""Restart interrupts unfinished Runs and preserves stored results."""

from datetime import UTC, datetime
from pathlib import Path

import pytest
from grafy_core.domain.runs import Run, RunStatus, RunTarget
from grafy_core.kernel.project import ProjectDocument
from grafy_core.kernel.state import InstanceState
from grafy_testkit.api.run_harness import (
    PROJECT_ID,
    USER_ID,
    WORKSPACE_ID,
    harness,
    main_graph,
)


async def test_close_leaves_an_unfinished_run_running_for_the_next_owner(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path, monkeypatch, project=ProjectDocument(graphs=(main_graph(),))
    )
    run = await service.start()
    await service.started()
    await service.running("value")

    await service.close()

    # Nobody watched the computation end, so the row says what is true: it was
    # running. Claiming a finish here would be an invention.
    assert run.status is RunStatus.RUNNING
    assert service.runner.cancelled == ["value"]
    assert "run_finished" not in service.events.kinds()
    assert service.events.kinds().count("run_started") == 1


async def test_a_restart_interrupts_the_unfinished_and_keeps_the_results(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path, monkeypatch, project=ProjectDocument(graphs=(main_graph(),))
    )
    value_target = RunTarget("value")
    done_before = await service.start(targets=[value_target])
    await service.started()
    await service.complete("value")
    abandoned = Run(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        graph_id="main",
        targets=(),
        started_by_user_id=USER_ID,
        status=RunStatus.RUNNING,
        created_at=datetime.now(UTC),
    )
    service.rows.insert(abandoned)
    await service.close()

    restart = service.restart()
    interrupted = await restart.service.recover_after_restart()

    assert [run.id for run in interrupted] == [abandoned.id]
    assert interrupted[0].status is RunStatus.INTERRUPTED
    assert interrupted[0].error
    assert interrupted[0].error_code == "interrupted"
    stored = await restart.service.get_run(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        run_id=abandoned.id,
    )
    assert stored.status is RunStatus.INTERRUPTED
    # What the previous owner stored survived it, so its work is still fresh and a
    # Run started here resumes from that frontier instead of repeating it.
    assert service.state_of(await restart.states(), "value") is InstanceState.FRESH
    resumed = await restart.start(targets=[value_target])
    assert resumed.status is RunStatus.SUCCEEDED
    assert restart.runner.calls == []
    assert done_before.status is RunStatus.SUCCEEDED
    await restart.close()


async def test_recovery_leaves_finished_runs_and_their_records_alone(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path, monkeypatch, project=ProjectDocument(graphs=(main_graph(),))
    )
    await service.start()
    await service.started()
    await service.complete("value", "sink")

    restart = service.restart()
    assert await restart.service.recover_after_restart() == []
    runs = await restart.service.list_runs(
        workspace_id=WORKSPACE_ID, project_id=PROJECT_ID
    )

    assert [run.status for run in runs] == [RunStatus.SUCCEEDED]
    assert service.state_of(await restart.states(), "sink") is InstanceState.FRESH
    await restart.close()
