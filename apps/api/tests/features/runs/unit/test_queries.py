"""Run and instance queries respect Workspace, Project and Graph boundaries."""

from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import TypedDict, Unpack
from uuid import UUID

import pytest
from grafy_api.features.runs.contracts import (
    RunNotFoundError,
    RunRejectedError,
)
from grafy_core.domain.runs import Run, RunStatus, RunTarget
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.project import ProjectDocument
from grafy_core.kernel.state import InstanceState
from grafy_testkit.api.run_harness import (
    OTHER_PROJECT_ID,
    OTHER_WORKSPACE_ID,
    PROJECT_ID,
    USER_ID,
    WORKSPACE_ID,
    RunServiceHarness,
    harness,
    main_graph,
    node_ids,
    side_graph,
)

from apps.api.tests.features.runs.unit.run_support import GRAPH


async def test_a_run_of_one_project_is_not_another_project_s_run(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path,
        monkeypatch,
        project=ProjectDocument(graphs=(main_graph(),)),
        other_project=ProjectDocument(graphs=(side_graph(),)),
    )
    run = await service.start()
    await service.started()

    with pytest.raises(RunNotFoundError):
        await service.service.get_run(
            workspace_id=WORKSPACE_ID,
            project_id=OTHER_PROJECT_ID,
            run_id=run.id,
        )
    assert (
        await service.service.list_runs(
            workspace_id=WORKSPACE_ID,
            project_id=OTHER_PROJECT_ID,
        )
        == []
    )
    await service.complete("value", "sink")
    await service.close()


async def test_instance_states_are_read_through_the_workspace_that_owns_them(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path, monkeypatch, project=ProjectDocument(graphs=(main_graph(),))
    )
    await service.start()
    await service.complete("value", "sink")

    states = await service.states()
    other = await service.service.instance_states(
        workspace_id=OTHER_WORKSPACE_ID,
        project_id=PROJECT_ID,
    )

    assert {snapshot.state for snapshot in states} == {InstanceState.FRESH}
    # Another Workspace has its own result store, so the same document reads there
    # as nothing having ever run.
    assert {snapshot.state for snapshot in other} == {InstanceState.STALE}
    assert set(service.store_factory.stores) == {WORKSPACE_ID, OTHER_WORKSPACE_ID}
    await service.close()


async def test_an_instance_the_project_does_not_hold_has_no_state(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path, monkeypatch, project=ProjectDocument(graphs=(main_graph(),))
    )

    with pytest.raises(RunRejectedError) as raised:
        await service.service.instance_result(
            workspace_id=WORKSPACE_ID,
            project_id=PROJECT_ID,
            key=InstanceKey(
                project_id=str(PROJECT_ID),
                graph_id=GRAPH,
                call_path=(),
                node_id="nowhere",
            ),
        )

    assert raised.value.code == "unknown_target"
    await service.close()


async def test_list_runs_narrows_to_the_active_ones_and_respects_the_limit(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path, monkeypatch, project=ProjectDocument(graphs=(main_graph(),))
    )
    first = await service.start(targets=[RunTarget("value")])
    await service.started()
    second = await service.start(targets=[RunTarget("sink")])
    await service.started()

    everything = await service.service.list_runs(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
    )
    active = await service.service.list_runs(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        active_only=True,
    )
    one = await service.service.list_runs(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        limit=1,
    )

    assert {run.id for run in everything} == {first.id, second.id}
    assert {run.id for run in active} == {first.id, second.id}
    assert len(one) == 1
    assert one[0].id in {first.id, second.id}
    await service.complete("value", run_id=first.id)
    await service.complete("sink", run_id=second.id)
    assert (
        await service.service.list_runs(
            workspace_id=WORKSPACE_ID,
            project_id=PROJECT_ID,
            active_only=True,
        )
        == []
    )
    await service.close()


def _seeded_run(
    service: RunServiceHarness, *, graph_id: str, at: datetime, ident: int
) -> UUID:
    row = Run(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        graph_id=graph_id,
        targets=(),
        started_by_user_id=USER_ID,
        status=RunStatus.SUCCEEDED,
        created_at=datetime.now(UTC),
    )
    row.id = UUID(int=ident)
    row.created_at = at
    service.rows.insert(row)
    return row.id


async def test_list_runs_keeps_one_graph_and_pages_back_from_a_run(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path, monkeypatch, project=ProjectDocument(graphs=(main_graph(),))
    )
    noon = datetime(2026, 12, 1, 12, tzinfo=UTC)
    newest = _seeded_run(
        service, graph_id="main", at=noon + timedelta(hours=1), ident=9
    )
    # Two Runs started in one instant are told apart by id, ascending.
    tied_low = _seeded_run(service, graph_id="main", at=noon, ident=2)
    tied_high = _seeded_run(service, graph_id="main", at=noon, ident=5)
    elsewhere = _seeded_run(service, graph_id="side", at=noon, ident=3)
    oldest = _seeded_run(
        service, graph_id="main", at=noon - timedelta(hours=1), ident=1
    )

    class ListRunsQuery(TypedDict, total=False):
        active_only: bool
        graph_id: str | None
        before: UUID | None
        limit: int

    async def listed(**query: Unpack[ListRunsQuery]) -> list[UUID]:
        runs = await service.service.list_runs(
            workspace_id=WORKSPACE_ID, project_id=PROJECT_ID, **query
        )
        return [run.id for run in runs]

    assert await listed() == [newest, tied_low, elsewhere, tied_high, oldest]
    assert await listed(graph_id="main") == [newest, tied_low, tied_high, oldest]
    assert await listed(graph_id="main", limit=2) == [newest, tied_low]
    assert await listed(graph_id="main", before=tied_low, limit=2) == [
        tied_high,
        oldest,
    ]
    assert await listed(graph_id="main", before=oldest) == []
    # The cursor may be a Run of another Graph: it marks a place, not a filter.
    assert await listed(graph_id="main", before=elsewhere) == [tied_high, oldest]
    assert await listed(graph_id="nowhere") == []
    await service.close()


async def test_paging_from_a_run_the_project_does_not_hold_is_not_found(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path, monkeypatch, project=ProjectDocument(graphs=(main_graph(),))
    )
    foreign = Run(
        workspace_id=OTHER_WORKSPACE_ID,
        project_id=OTHER_PROJECT_ID,
        graph_id="main",
        targets=(),
        started_by_user_id=USER_ID,
        status=RunStatus.RUNNING,
        created_at=datetime.now(UTC),
    )
    service.rows.insert(foreign)

    for cursor in (foreign.id, UUID(int=404)):
        with pytest.raises(RunNotFoundError):
            await service.service.list_runs(
                workspace_id=WORKSPACE_ID, project_id=PROJECT_ID, before=cursor
            )
    await service.close()


async def test_a_project_that_was_never_run_reads_as_stale_without_a_scheduler(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path, monkeypatch, project=ProjectDocument(graphs=(main_graph(),))
    )

    states = await service.states()

    assert node_ids(states) == {"value", "sink"}
    assert {snapshot.state for snapshot in states} == {InstanceState.STALE}
    assert service.builder.built == []
    assert service.events.recorded == []
    await service.close()
