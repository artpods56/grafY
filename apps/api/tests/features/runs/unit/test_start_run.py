"""Run admission, concurrent demand and reuse of fresh results under ADR 0020."""

from pathlib import Path

import pytest
from grafy_api.features.runs.contracts import RunRejectedError
from grafy_core.domain.runs import RunStatus, RunTarget
from grafy_core.kernel.project import ProjectDocument
from grafy_core.kernel.state import InstanceState
from grafy_testkit.api.run_harness import (
    PROJECT_ID,
    SECRET_OPERATOR,
    USER_ID,
    VALUE_OPERATOR,
    WORKSPACE_ID,
    FakeSecretRevisionResolver,
    caller_graph,
    child_graph,
    edge,
    graph,
    harness,
    input_node,
    main_graph,
    never_node,
    output_node,
    side_graph,
    value_node,
)

from apps.api.tests.features.runs.unit.run_support import GRAPH


def graph_of(*, refresh: dict[str, int] | None = None, value: int = 1):
    return graph(
        GRAPH,
        [input_node("in", "x"), never_node("keep"), output_node("out", "r")],
        [edge("in", "keep"), edge("keep", "out")],
        refresh=refresh,
    )


async def test_a_run_is_recorded_announced_and_waits_for_its_own_computation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path, monkeypatch, project=ProjectDocument(graphs=(main_graph(),))
    )

    value_target = RunTarget("value")
    run = await service.start(targets=[value_target])
    started = await service.started()
    await service.running("value")

    assert started.id == run.id
    assert run.status is RunStatus.RUNNING
    assert started.graph_id == GRAPH
    assert started.targets == (value_target,)
    assert started.started_by_user_id == USER_ID
    assert service.runner.calls == ["value"]
    # Nothing has finished, so nothing has been saved and no outcome was announced.
    # The one announcement that did follow the start is the state the computation
    # moved to: the room was told it was running without being asked.
    assert service.rows.saved == []
    assert service.events.kinds() == ["run_started", "instances_changed"]

    finished = await service.complete("value")

    assert finished.id == run.id
    assert finished.status is RunStatus.SUCCEEDED
    assert finished.finished_at is not None
    assert finished.error is None
    assert service.rows.saved == [run.id]
    stored = await service.service.get_run(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        run_id=run.id,
    )
    assert stored.status is RunStatus.SUCCEEDED
    await service.close()


async def test_no_targets_means_the_whole_graph_that_was_named(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path,
        monkeypatch,
        project=ProjectDocument(
            graphs=(
                main_graph(),
                side_graph("lonely"),
            )
        ),
    )

    run = await service.start()
    await service.started()
    await service.running("value")

    # ``side`` is another definition in the same Project, and an instance of it is
    # not part of a Run that named ``main``. ``sink`` is part of it but sits behind
    # ``value``, so it waits rather than being started and then corrected.
    assert run.targets == ()
    assert service.runner.calls == ["value"]
    assert service.state_of(await service.states(GRAPH), "sink") is InstanceState.QUEUED

    service.release("value")
    await service.running("sink")
    assert (await service.complete("sink")).status is RunStatus.SUCCEEDED
    assert service.runner.calls == ["value", "sink"]
    await service.close()


async def test_two_runs_in_one_project_are_both_active_and_both_announced(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path,
        monkeypatch,
        project=ProjectDocument(
            graphs=(
                main_graph(),
                side_graph(),
            )
        ),
    )

    first = await service.start(targets=[RunTarget("value")])
    await service.started()
    second = await service.start(graph_id="side", targets=[RunTarget("solo")])
    await service.started()
    await service.running("solo")

    active = await service.service.list_runs(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        active_only=True,
    )

    assert {run.id for run in active} == {first.id, second.id}
    assert all(run.status is RunStatus.RUNNING for run in active)
    assert service.events.kinds().count("run_started") == 2
    # One Project, one concurrency budget: the second Run joined the scheduler the
    # first one built instead of opening a second one beside it.
    assert service.builder.built == [(WORKSPACE_ID, PROJECT_ID)]

    service.release("value")
    assert await service.finished(first.id)
    service.release("solo")
    assert (await service.finished(second.id)).status is RunStatus.SUCCEEDED
    assert service.runner.calls == ["value", "solo"]
    assert (
        await service.service.list_runs(
            workspace_id=WORKSPACE_ID,
            project_id=PROJECT_ID,
            active_only=True,
        )
        == []
    )
    await service.close()


async def test_a_run_over_what_is_already_fresh_finishes_without_computing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path, monkeypatch, project=ProjectDocument(graphs=(main_graph(),))
    )
    first = await service.start()
    await service.started()
    await service.complete("value", "sink")
    computed = list(service.runner.calls)

    mark = service.mark()
    second = await service.start()
    started = await service.started(after=mark)
    finished = await service.finished(after=mark)

    assert second.id != first.id
    # A Run that asked for what already held is still a Run: recorded, announced and
    # answered with a status, in the same call that started it.
    assert second.status is RunStatus.SUCCEEDED
    assert started.id == second.id and started.status is RunStatus.SUCCEEDED
    assert finished.id == second.id and finished.status is RunStatus.SUCCEEDED
    assert finished.error is None
    assert service.runner.calls == computed
    assert service.rows.added == [first.id, second.id]
    assert service.rows.saved == [first.id, second.id]
    await service.close()


async def test_a_run_whose_targets_are_a_fresh_frontier_runs_only_what_is_stale(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path, monkeypatch, project=ProjectDocument(graphs=(main_graph(),))
    )
    await service.start(targets=[RunTarget("value")])
    await service.started()
    await service.complete("value")

    run = await service.start(targets=[RunTarget("sink")])
    await service.running("sink")

    # ``value`` is fresh, so only ``sink`` is demanded and the store is what feeds
    # the plan's closure instead of a second computation.
    assert service.runner.calls == ["value", "sink"]
    assert (await service.complete("sink", run_id=run.id)).id == run.id
    await service.close()


async def test_a_graph_the_project_does_not_hold_is_rejected(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path, monkeypatch, project=ProjectDocument(graphs=(main_graph(),))
    )

    with pytest.raises(RunRejectedError) as raised:
        await service.start(graph_id="nowhere")

    assert raised.value.code == "unknown_graph"
    assert service.rows.added == []
    await service.close()


async def test_a_target_that_is_not_an_instance_is_rejected(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path, monkeypatch, project=ProjectDocument(graphs=(main_graph(),))
    )

    with pytest.raises(RunRejectedError) as raised:
        await service.start(targets=[RunTarget("nowhere")])

    assert raised.value.code == "unknown_target"
    assert service.rows.added == []
    assert service.runner.calls == []
    await service.close()


async def test_a_service_node_target_is_rejected_with_its_node_id(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path,
        monkeypatch,
        project=ProjectDocument(graphs=(main_graph(),)),
        service_operators=[(VALUE_OPERATOR, 1)],
    )

    with pytest.raises(RunRejectedError) as raised:
        await service.start(targets=[RunTarget("value")])

    assert raised.value.code == "nothing_to_compute"
    assert raised.value.node_id == "value"
    assert service.rows.added == []
    await service.close()


async def test_a_target_that_is_not_an_instance_names_its_node_id(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path, monkeypatch, project=ProjectDocument(graphs=(main_graph(),))
    )

    with pytest.raises(RunRejectedError) as raised:
        await service.start(targets=[RunTarget("nowhere")])

    assert raised.value.node_id == "nowhere"
    await service.close()


async def test_an_operator_this_build_does_not_register_rejects_the_run(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # This deployment never registered ``test.never``, so a document naming it has
    # nothing trustworthy to fingerprint and the Run must say so.
    service = harness(
        tmp_path,
        monkeypatch,
        project=ProjectDocument(
            graphs=(graph(GRAPH, [value_node("v"), never_node("gone")]),)
        ),
        registers=(VALUE_OPERATOR, SECRET_OPERATOR),
    )

    with pytest.raises(RunRejectedError) as raised:
        await service.start()

    assert raised.value.code == "unknown_operator"
    # Nothing was demanded on the strength of an operator nobody registered: no
    # row, no computation, no announcement to take back.
    assert service.rows.added == []
    assert service.runner.calls == []
    assert service.events.recorded == []
    await service.close()


async def test_a_boundary_node_is_reusable_where_a_registered_node_is_not(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The ADR half that says a Graph boundary passes its input straight through.

    ``EXACT`` is what that claim has to mean for a boundary, and the way to see it
    is an explicit refresh: a node whose result is reused does not move.
    """
    service = harness(
        tmp_path, monkeypatch, project=ProjectDocument(graphs=(graph_of(),))
    )

    run = await service.start()
    await service.started()
    await service.running("in")
    # The non-reusing node waits for the input that reaches it, and the output that
    # reads the non-reusing node waits for that.
    assert service.runner.calls == ["in"]
    service.release("in")
    await service.running("keep")
    service.release("keep")
    assert (await service.complete("out", run_id=run.id)).status is RunStatus.SUCCEEDED
    assert service.runner.calls == ["in", "keep", "out"]

    # An explicit refresh is a document command, so it reaches a Run as an edit of
    # the generations. Only what does not reuse its result moves with it.
    service.documents.edit(
        ProjectDocument(graphs=(graph_of(refresh={"in": 1, "keep": 1}),))
    )
    service.reset_runner()
    refreshed = await service.start()
    await service.running("keep")

    assert refreshed.status is RunStatus.RUNNING
    assert service.runner.calls == ["keep"]
    service.release("keep")
    await service.running("out")
    finished = await service.complete("out", run_id=refreshed.id)
    assert finished.status is RunStatus.SUCCEEDED
    await service.close()


async def test_two_calls_of_one_graph_with_one_value_compute_once(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    secrets = FakeSecretRevisionResolver({"api_key": "revision-1"})
    service = harness(
        tmp_path,
        monkeypatch,
        project=ProjectDocument(
            graphs=(
                caller_graph("call-a", "call-b", mark="one-value"),
                child_graph(),
            )
        ),
        secrets=secrets,
    )

    run = await service.start()
    await service.started()
    await service.running("in")
    service.release("in")
    await service.running("f")
    service.release("f")
    await service.complete("out", "seen-by-call-a")

    assert service.runner.calls == ["in", "f", "out", "seen-by-call-a"]
    # One node, one secret revision and one value reached by two call paths is one
    # computation, whose single result serves both instances.
    # Both call paths read the same secret under one identity, and that is the only
    # identity this document declares: a second call path adds no second reading.
    assert {(call[0], call[1], call[2], call[3]) for call in secrets.calls} == {
        (str(PROJECT_ID), "child", "f", "api_key")
    }
    states = await service.states()
    callees = [
        snapshot
        for snapshot in states
        if snapshot.key.node_id == "f" and snapshot.key.call_path
    ]
    assert {snapshot.key.call_path for snapshot in callees} == {
        ("call-a",),
        ("call-b",),
    }
    assert {snapshot.state for snapshot in callees} == {InstanceState.FRESH}
    assert len({snapshot.fingerprint for snapshot in callees}) == 1
    assert run.graph_id == GRAPH
    await service.close()
