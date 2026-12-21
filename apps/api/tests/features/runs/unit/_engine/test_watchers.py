"""How computation failures reach Runs and instance results across retries."""

from pathlib import Path

import pytest
from grafy_api.features.runs.errors import NodeComputationError
from grafy_core.domain.runs import RunStatus, RunTarget
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.project import ProjectDocument
from grafy_core.kernel.state import InstanceState
from grafy_testkit.api.run_harness import (
    PROJECT_ID,
    WORKSPACE_ID,
    graph,
    harness,
    main_graph,
    value_node,
)

from apps.api.tests.features.runs.unit.run_support import GRAPH


async def test_a_failing_computation_fails_the_run_and_the_instance(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path, monkeypatch, project=ProjectDocument(graphs=(main_graph(),))
    )
    service.runner.fail_with("value", "the sandbox refused to start")

    run = await service.start(targets=[RunTarget("value")])
    await service.started()
    finished = await service.complete("value")

    assert finished.id == run.id
    assert finished.status is RunStatus.FAILED
    assert finished.error == "the sandbox refused to start"
    states = await service.states(GRAPH)
    failed = next(snapshot for snapshot in states if snapshot.key.node_id == "value")
    assert failed.state is InstanceState.FAILED
    assert failed.error == "the sandbox refused to start"
    # A failure belongs to the instance, never to the result store: nothing was
    # appended, so a rerun is a retry rather than a cache hit.
    assert await service.store.get_result(failed.fingerprint) is None
    await service.close()


async def test_a_failure_says_why_on_the_run_and_on_the_instance(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path, monkeypatch, project=ProjectDocument(graphs=(main_graph(),))
    )
    service.runner.fail_with(
        "value",
        NodeComputationError(
            "Node 'value' needs the secret 'api_key'",
            code="missing_key",
            detail={"secret_name": "api_key", "node_id": "value"},
        ),
    )

    await service.start(targets=[RunTarget("value")])
    await service.started()
    finished = await service.complete("value")

    assert finished.error == "Node 'value' needs the secret 'api_key'"
    assert finished.error_code == "missing_key"
    assert finished.error_detail == {
        "secret_name": "api_key",
        "node_id": "value",
        "failed_steps": 1,
        "step": {"graph_id": GRAPH, "node_id": "value", "call_path": []},
    }
    stored = await service.service.get_run(
        workspace_id=WORKSPACE_ID, project_id=PROJECT_ID, run_id=finished.id
    )
    assert stored.error_code == "missing_key"
    failed = next(
        snapshot
        for snapshot in await service.states(GRAPH)
        if snapshot.key.node_id == "value"
    )
    assert failed.error_code == "missing_key"
    assert failed.error_detail == {"secret_name": "api_key", "node_id": "value"}
    await service.close()


async def test_a_failure_nobody_classified_is_internal(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path, monkeypatch, project=ProjectDocument(graphs=(main_graph(),))
    )
    service.runner.fail_with("value", "the sandbox refused to start")

    await service.start(targets=[RunTarget("value")])
    await service.started()
    finished = await service.complete("value")

    assert finished.error_code == "internal"
    assert finished.error_detail is not None
    assert finished.error_detail["failed_steps"] == 1
    failed = next(
        snapshot
        for snapshot in await service.states(GRAPH)
        if snapshot.key.node_id == "value"
    )
    assert failed.error_code == "internal"
    assert failed.error_detail is None
    await service.close()


async def test_a_run_with_two_failures_reports_the_first_in_plan_order(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    two = graph(GRAPH, [value_node("zeta", value=1), value_node("alpha", value=2)])
    service = harness(tmp_path, monkeypatch, project=ProjectDocument(graphs=(two,)))
    service.runner.fail_with(
        "zeta",
        NodeComputationError(
            "Input 'text' is not connected",
            code="missing_input",
            detail={"port": "text"},
        ),
    )
    service.runner.fail_with(
        "alpha",
        NodeComputationError(
            "Setting 'dpi' is invalid",
            code="invalid_setting",
            detail={"field": "dpi"},
        ),
    )

    await service.start()
    await service.started()
    await service.running("zeta", "alpha")
    # ``zeta`` fails first, but the Run names the failure that comes first in the
    # plan, so two clients reading one Run always tell the same story.
    mark = service.mark()
    service.release("zeta")
    await service.published(after=mark)
    finished = await service.complete("alpha")

    assert finished.error_code == "invalid_setting"
    assert finished.error_detail == {
        "field": "dpi",
        "failed_steps": 2,
        "step": {"graph_id": GRAPH, "node_id": "alpha", "call_path": []},
    }
    await service.close()


async def test_a_run_whose_upstream_failed_reports_the_message_and_ran_nothing_else(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path, monkeypatch, project=ProjectDocument(graphs=(main_graph(),))
    )
    service.runner.fail_with("value", "no upstream value")

    await service.start()
    await service.started()
    finished = await service.complete("value")

    assert finished.status is RunStatus.FAILED
    assert "no upstream value" in (finished.error or "")
    assert service.runner.calls == ["value"]
    states = await service.states(GRAPH)
    # The downstream computation was skipped rather than run against a missing
    # input, and a skip is not a failure of that instance's own.
    assert service.state_of(states, "sink") is InstanceState.STALE
    await service.close()


async def test_a_rerun_after_a_failure_replaces_the_pointer_of_a_later_attempt(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path, monkeypatch, project=ProjectDocument(graphs=(main_graph(),))
    )
    service.runner.fail_with("value", "the provider was down")
    value_target = RunTarget("value")
    await service.start(targets=[value_target])
    await service.started()
    failed = await service.complete("value")
    assert failed.status is RunStatus.FAILED
    assert (
        service.state_of(await service.states(GRAPH), "value") is InstanceState.FAILED
    )

    outcome, result = await service.service.instance_result(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        key=InstanceKey(
            project_id=str(PROJECT_ID), graph_id=GRAPH, call_path=(), node_id="value"
        ),
    )
    assert outcome.state is InstanceState.FAILED
    assert result is None

    service.runner.failures.clear()
    retry = await service.start(targets=[value_target])
    assert (await service.complete("value", run_id=retry.id)).id == retry.id

    assert service.state_of(await service.states(GRAPH), "value") is InstanceState.FRESH
    await service.close()
