"""Run admission, concurrent demand and reuse of fresh results under ADR 0020."""

from pathlib import Path

import pytest
from grafy_api.features.runs.contracts import RunRejectedError
from grafy_core.domain.runs import RunStatus, RunTarget
from grafy_core.kernel.project import GraphDefinition, ProjectDocument
from grafy_core.kernel.state import InstanceState
from grafy_testkit.api.run_harness import (
    PROJECT_ID,
    SECRET_OPERATOR,
    USER_ID,
    VALUE_OPERATOR,
    WORKSPACE_ID,
    FakeSecretRevisionResolver,
    call_node,
    caller_graph,
    child_graph,
    edge,
    graph,
    harness,
    main_graph,
    never_node,
    origin,
    secret_node,
    side_graph,
    value_node,
)

from apps.api.tests.features.runs.unit.run_support import (
    GRAPH,
    lost_input_project,
    lost_output_project,
)


def unread_call_graph() -> GraphDefinition:
    """``main`` placing ``child`` once, with nothing reading what the call exposes."""
    return graph(GRAPH, [call_node("call", "child")], origins=[origin("call")])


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


async def test_no_targets_includes_what_an_unread_call_node_exposes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path,
        monkeypatch,
        project=ProjectDocument(graphs=(unread_call_graph(), child_graph())),
    )

    run = await service.start()
    await service.running("f")
    finished = await service.complete("f", run_id=run.id)

    assert finished.status is RunStatus.SUCCEEDED
    assert finished.targets == ()
    assert [request.instance.key.call_path for request in service.runner.requests] == [
        ("call",)
    ]
    await service.close()


async def test_a_call_node_target_computes_the_steps_behind_its_outputs(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path,
        monkeypatch,
        project=ProjectDocument(graphs=(unread_call_graph(), child_graph())),
    )

    run = await service.start(targets=[RunTarget("call")])
    await service.running("f")
    finished = await service.complete("f", run_id=run.id)

    assert finished.status is RunStatus.SUCCEEDED
    # The Run keeps what was asked for, not the steps it resolved to.
    assert finished.targets == (RunTarget("call"),)
    assert [request.instance.key.call_path for request in service.runner.requests] == [
        ("call",)
    ]
    await service.close()


async def test_a_call_node_of_a_graph_with_no_output_is_nothing_to_compute(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path,
        monkeypatch,
        project=ProjectDocument(
            graphs=(
                graph(GRAPH, [call_node("call", "child")]),
                graph("child", []),
            )
        ),
    )

    with pytest.raises(RunRejectedError) as raised:
        await service.start(targets=[RunTarget("call")])

    assert raised.value.code == "nothing_to_compute"
    assert raised.value.node_id == "call"
    assert service.rows.added == []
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
    await service.running("f")
    service.release("f")
    await service.complete("seen-by-call-a")

    assert service.runner.calls == ["f", "seen-by-call-a"]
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


@pytest.mark.parametrize(
    "targets",
    [
        (),
        (RunTarget("k"),),
        (RunTarget("v", ("k",)),),
        (RunTarget("after"),),
        (RunTarget("alone"), RunTarget("k")),
    ],
    ids=["whole-graph", "call", "step-in-call", "downstream", "beside-a-good-one"],
)
async def test_a_run_that_needs_a_call_with_a_lost_input_is_rejected(
    targets: tuple[RunTarget, ...], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(tmp_path, monkeypatch, project=lost_input_project())

    with pytest.raises(RunRejectedError) as raised:
        await service.start(targets=targets)

    assert raised.value.code == "invalid_document"
    assert raised.value.node_id == "k"
    assert "Node 'k' of graph 'main' has no input 'value'" in str(raised.value)
    assert service.rows.added == []
    assert service.runner.calls == []
    await service.close()


@pytest.mark.parametrize(
    "targets",
    [(), (RunTarget("reader"),), (RunTarget("after"),)],
    ids=["whole-graph", "reader", "downstream"],
)
async def test_a_run_that_needs_a_lost_call_output_is_rejected(
    targets: tuple[RunTarget, ...], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(tmp_path, monkeypatch, project=lost_output_project())

    with pytest.raises(RunRejectedError) as raised:
        await service.start(targets=targets)

    assert raised.value.code == "invalid_document"
    assert raised.value.node_id == "k"
    assert "Node 'k' of graph 'main' has no output 'gone'" in str(raised.value)
    assert service.rows.added == []
    assert service.runner.calls == []
    await service.close()


@pytest.mark.parametrize(
    ("project", "target", "computed"),
    [
        (lost_input_project(), "alone", "alone"),
        (lost_input_project(), "src", "src"),
        (lost_output_project(), "alone", "alone"),
        (lost_output_project(), "k", "v"),
    ],
    ids=["beside-input", "upstream-of-input", "beside-output", "call-itself"],
)
async def test_a_step_that_does_not_need_the_broken_connection_still_runs(
    project: ProjectDocument,
    target: str,
    computed: str,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    service = harness(tmp_path, monkeypatch, project=project)

    run = await service.start(targets=[RunTarget(target)])
    finished = await service.complete(computed, run_id=run.id)

    assert finished.status is RunStatus.SUCCEEDED
    assert service.runner.calls == [computed]
    await service.close()


async def test_a_disabled_stale_connection_does_not_block_its_call(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(tmp_path, monkeypatch, project=lost_input_project(enabled=False))

    run = await service.start(targets=[RunTarget("k")])
    finished = await service.complete("v", "w", run_id=run.id)

    assert finished.status is RunStatus.SUCCEEDED
    assert sorted(service.runner.calls) == ["v", "w"]
    await service.close()


async def test_a_value_held_on_a_lost_call_input_rejects_the_run(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    held = graph(GRAPH, [call_node("k", "child")], origins=[origin("k")])
    child = graph("child", [secret_node("v")], origins=[origin("v")])
    service = harness(
        tmp_path, monkeypatch, project=ProjectDocument(graphs=(held, child))
    )

    with pytest.raises(RunRejectedError) as raised:
        await service.start(targets=[RunTarget("k")])

    assert raised.value.code == "invalid_document"
    assert raised.value.node_id == "k"
    await service.close()


async def test_a_whole_run_rejects_a_broken_call_that_exposes_no_output(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    main = graph(
        GRAPH, [value_node("src"), call_node("k", "child")], [edge("src", "k")]
    )
    service = harness(
        tmp_path,
        monkeypatch,
        project=ProjectDocument(graphs=(main, graph("child", []))),
    )

    with pytest.raises(RunRejectedError) as raised:
        await service.start()

    assert raised.value.code == "invalid_document"
    assert service.runner.calls == []
    await service.close()
