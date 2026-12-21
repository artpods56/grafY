"""Instance output history and Run credit for computed and cached results."""

from pathlib import Path

import pytest
from grafy_api.features.runs.contracts import RunRejectedError
from grafy_core.domain.runs import RunStatus, RunTarget
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.project import ProjectDocument
from grafy_testkit.api.run_harness import (
    PROJECT_ID,
    USER_ID,
    VALUE_OPERATOR,
    WORKSPACE_ID,
    RunServiceHarness,
    harness,
    main_graph,
    side_graph,
)

from apps.api.tests.features.runs.unit.run_support import GRAPH, fingerprint_of


async def _history(service: RunServiceHarness, node_id: str, graph_id: str = GRAPH):
    return await service.service.instance_history(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        key=InstanceKey(
            project_id=str(PROJECT_ID), graph_id=graph_id, call_path=(), node_id=node_id
        ),
    )


async def test_each_run_that_computes_a_new_output_adds_a_history_entry(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path, monkeypatch, project=ProjectDocument(graphs=(main_graph(value=1),))
    )
    value_target = RunTarget("value")
    first = await service.start(targets=[value_target])
    await service.running("value")
    fp_a = fingerprint_of(service, "value")
    await service.complete("value", run_id=first.id)

    service.documents.edit(ProjectDocument(graphs=(main_graph(value=2),)))
    await service.service.project_changed(
        workspace_id=WORKSPACE_ID, project_id=PROJECT_ID
    )
    service.reset_runner()
    second = await service.start(targets=[value_target])
    await service.running("value")
    fp_b = fingerprint_of(service, "value")
    await service.complete("value", run_id=second.id)

    snapshot, entries = await _history(service, "value")
    assert snapshot.last_result_fingerprint == fp_b
    [(newest, newest_result), (oldest, oldest_result)] = entries
    assert (newest.fingerprint, newest.run_id) == (fp_b, second.id)
    assert (oldest.fingerprint, oldest.run_id) == (fp_a, first.id)
    assert newest.started_by_user_id == oldest.started_by_user_id == USER_ID
    assert newest.settings == {
        "operator_id": VALUE_OPERATOR,
        "operator_version": 1,
        "config": {"value": 2},
        "engines": [],
    }
    assert oldest.settings is not None and oldest.settings["config"] == {"value": 1}
    assert newest_result is not None and newest_result.fingerprint == fp_b
    assert oldest_result is not None and oldest_result.fingerprint == fp_a

    # Setting the value back makes the older output the one shown, with no Run
    # and no new entry; a Run asking for it again records nothing either.
    service.documents.edit(ProjectDocument(graphs=(main_graph(value=1),)))
    await service.service.project_changed(
        workspace_id=WORKSPACE_ID, project_id=PROJECT_ID
    )
    snapshot, entries = await _history(service, "value")
    assert snapshot.last_result_fingerprint == fp_a
    assert [entry.fingerprint for entry, _ in entries] == [fp_b, fp_a]
    again = await service.start(targets=[value_target])
    assert (await service.finished(again.id)).status is RunStatus.SUCCEEDED
    _, entries = await _history(service, "value")
    assert [entry.fingerprint for entry, _ in entries] == [fp_b, fp_a]


async def test_a_target_pointed_at_a_stored_result_credits_the_run(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # ``solo`` computes what ``value`` computes, so its Run finds the result stored.
    service = harness(
        tmp_path,
        monkeypatch,
        project=ProjectDocument(
            graphs=(
                main_graph(value=7),
                side_graph("solo", value=7),
            )
        ),
    )
    await service.start(targets=[RunTarget("value")])
    await service.running("value")
    await service.complete("value")

    run = await service.start(graph_id="side", targets=[RunTarget("solo")])

    assert service.runner.calls == ["value"]
    _, [(entry, result)] = await _history(service, "solo", "side")
    assert entry.run_id == run.id
    assert entry.started_by_user_id == USER_ID
    assert entry.settings is not None and entry.settings["config"] == {"value": 7}
    assert result is not None


async def test_the_history_of_an_unknown_instance_is_rejected(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path, monkeypatch, project=ProjectDocument(graphs=(main_graph(),))
    )

    with pytest.raises(RunRejectedError) as rejected:
        await _history(service, "nowhere")

    assert rejected.value.code == "unknown_target"
