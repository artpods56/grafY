"""Instance state and result publication while computations and edits overlap."""

import asyncio
from pathlib import Path

import pytest
from grafy_core.domain.runs import RunStatus, RunTarget
from grafy_core.kernel.project import ProjectDocument
from grafy_core.kernel.state import InstanceState
from grafy_testkit.api.run_harness import (
    PROJECT_ID,
    WORKSPACE_ID,
    harness,
    main_graph,
)

from apps.api.tests.features.runs.unit.run_support import GRAPH, fingerprint_of


async def test_an_edit_during_a_run_leaves_the_instance_stale_and_the_result_found(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path, monkeypatch, project=ProjectDocument(graphs=(main_graph(value=1),))
    )

    sink_target = RunTarget("sink")
    run = await service.start(targets=[sink_target])
    await service.started()
    await service.running("value")
    computed_for = fingerprint_of(service, "value")
    assert run.targets == (sink_target,)

    # A collaborator moves the node the computation is busy with. The Run asked for
    # ``sink``, so its plan stands, and what ``value`` produces still belongs to
    # the fingerprint it was computed under.
    service.documents.edit(ProjectDocument(graphs=(main_graph(value=2),)))
    service.release("value")
    await service.running("sink")
    finished = await service.complete("sink")

    assert finished.id == run.id
    assert finished.status is RunStatus.SUCCEEDED
    stored = await service.store.get_result(computed_for)
    assert stored is not None

    states = await service.states(GRAPH)
    value = next(snapshot for snapshot in states if snapshot.key.node_id == "value")
    assert value.state is InstanceState.STALE
    assert value.fingerprint != computed_for
    # The document moved on, yet the instance still points at what it last produced.
    assert value.last_result_fingerprint == computed_for
    assert service.state_of(states, "sink") is InstanceState.STALE

    snapshot, result = await service.service.instance_result(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        key=value.key,
    )
    assert snapshot.state is InstanceState.STALE
    assert result is not None
    assert result.fingerprint == computed_for
    await service.close()


async def test_the_run_after_an_edit_demands_the_new_fingerprint(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path, monkeypatch, project=ProjectDocument(graphs=(main_graph(value=1),))
    )
    value_target = RunTarget("value")
    first = await service.start(targets=[value_target])
    await service.started()
    await service.running("value")
    computed_for = fingerprint_of(service, "value")
    await service.complete("value")
    assert service.state_of(await service.states(GRAPH), "value") is InstanceState.FRESH

    service.documents.edit(ProjectDocument(graphs=(main_graph(value=2),)))
    await service.service.project_changed(
        workspace_id=WORKSPACE_ID, project_id=PROJECT_ID
    )

    # The edit alone did not run anything; it only made the instance stale.
    assert service.runner.calls == ["value"]
    assert service.state_of(await service.states(GRAPH), "value") is InstanceState.STALE

    service.reset_runner()
    second = await service.start(targets=[value_target])
    await service.running("value")

    assert second.id != first.id
    assert service.runner.calls == ["value"]
    # What it is busy computing is the edited node's own fingerprint, not the one the
    # earlier Run stored under.
    assert fingerprint_of(service, "value") != computed_for
    finished = await service.complete("value", run_id=second.id)
    assert finished.status is RunStatus.SUCCEEDED
    assert service.state_of(await service.states(GRAPH), "value") is InstanceState.FRESH
    await service.close()


async def test_a_computation_in_flight_is_published_before_anything_finishes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path,
        monkeypatch,
        project=ProjectDocument(graphs=(main_graph(),)),
        concurrency=1,
    )

    mark = service.mark()
    await service.start()
    published = await service.published(after=mark)

    # One computation is holding still and the other waits on it, and the room was
    # told both without anyone asking, before either of them had anything to show.
    assert published.state_of("value") is InstanceState.RUNNING
    assert published.state_of("sink") is InstanceState.QUEUED
    assert "run_finished" not in service.events.kinds()[mark:]
    await service.running("value")

    assert (await service.complete("value", "sink")).status is RunStatus.SUCCEEDED
    await service.close()


async def test_an_instance_the_edit_removed_is_published_as_removed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path, monkeypatch, project=ProjectDocument(graphs=(main_graph(),))
    )
    await service.start()
    await service.complete("value", "sink")
    before = service.mark()

    service.documents.edit(ProjectDocument(graphs=(main_graph(with_sink=False),)))
    await service.service.project_changed(
        workspace_id=WORKSPACE_ID, project_id=PROJECT_ID
    )

    published = await service.published(after=before)
    # What left the document is named by key. What did not move is not repeated: the
    # instance that stayed fresh is not in the delta, and the room already holds it.
    assert [key.node_id for key in published.removed] == ["sink"]
    assert published.changed == ()
    await service.close()


async def test_a_document_that_did_not_move_publishes_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path, monkeypatch, project=ProjectDocument(graphs=(main_graph(),))
    )
    await service.start()
    await service.complete("value", "sink")
    before = len(service.events.published())

    await service.service.project_changed(
        workspace_id=WORKSPACE_ID, project_id=PROJECT_ID
    )

    assert len(service.events.published()) == before
    await service.close()


async def test_room_cancellation_does_not_cancel_queued_derivation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path,
        monkeypatch,
        project=ProjectDocument(graphs=(main_graph(),)),
        concurrency=1,
    )
    entered = asyncio.Event()
    release = asyncio.Event()
    finished = asyncio.Event()
    cancelled = asyncio.Event()

    async def derive(_runtime: object) -> None:
        entered.set()
        try:
            await release.wait()
            finished.set()
        except asyncio.CancelledError:
            cancelled.set()
            raise

    monkeypatch.setattr(service.service._publisher, "_publish", derive)  # pyright: ignore[reportPrivateUsage]

    async def room():
        await service.service.project_changed(
            workspace_id=WORKSPACE_ID, project_id=PROJECT_ID, wait=False
        )
        await asyncio.Event().wait()

    caller = asyncio.create_task(room())
    try:
        await entered.wait()
        caller.cancel()
        await asyncio.gather(caller, return_exceptions=True)
        assert not cancelled.is_set()
        release.set()
        await finished.wait()
    finally:
        release.set()
        caller.cancel()
        await asyncio.gather(caller, return_exceptions=True)
        await service.close()


async def test_toggling_config_back_to_a_cached_value_restores_its_result(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path, monkeypatch, project=ProjectDocument(graphs=(main_graph(value=1),))
    )

    # Run config A (value=1).
    value_target = RunTarget("value")
    run_a = await service.start(targets=[value_target])
    await service.running("value")
    fp_a = fingerprint_of(service, "value")
    await service.complete("value", run_id=run_a.id)

    # Toggle to config B (value=2) and run.
    service.documents.edit(ProjectDocument(graphs=(main_graph(value=2),)))
    await service.service.project_changed(
        workspace_id=WORKSPACE_ID, project_id=PROJECT_ID
    )
    service.reset_runner()
    run_b = await service.start(targets=[value_target])
    await service.running("value")
    fp_b = fingerprint_of(service, "value")
    assert fp_b != fp_a
    await service.complete("value", run_id=run_b.id)

    # Toggle back to config A (value=1): it is already fresh in the result store,
    # so both snapshot and instance_result must return fp_a instead of stale fp_b.
    service.documents.edit(ProjectDocument(graphs=(main_graph(value=1),)))
    await service.service.project_changed(
        workspace_id=WORKSPACE_ID, project_id=PROJECT_ID
    )
    states = await service.states(GRAPH)
    value_state = next(s for s in states if s.key.node_id == "value")
    assert value_state.state is InstanceState.FRESH
    assert value_state.fingerprint == fp_a
    assert value_state.last_result_fingerprint == fp_a

    snapshot, result = await service.service.instance_result(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        key=value_state.key,
    )
    assert snapshot.last_result_fingerprint == fp_a
    assert result is not None
    assert result.fingerprint == fp_a

    # Rerunning the fresh target updates its persisted pointer to fp_a too.
    service.reset_runner()
    await service.start(targets=[value_target])
    assert service.runner.calls == []
    pointer = await service.store.get_pointer(value_state.key)
    assert pointer is not None
    assert pointer.last_result_fingerprint == fp_a

    # Moving to an uncached config C (value=3) now keeps showing A while stale.
    service.documents.edit(ProjectDocument(graphs=(main_graph(value=3),)))
    await service.service.project_changed(
        workspace_id=WORKSPACE_ID, project_id=PROJECT_ID
    )
    stale_snapshot, stale_result = await service.service.instance_result(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        key=value_state.key,
    )
    assert stale_snapshot.state is InstanceState.STALE
    assert stale_snapshot.last_result_fingerprint == fp_a
    assert stale_result is not None
    assert stale_result.fingerprint == fp_a
    await service.close()
