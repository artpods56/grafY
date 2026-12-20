"""Run HTTP routes: tenancy, capability, demand, cancel, instances and results.

ADR 0020 makes a Run a demand for targets to become fresh, keeps any number of them
active in one Project, withdraws one demand without stopping work another Run still
needs, and derives instance state from the document instead of storing it. Each claim
is checked here over HTTP with the computation gated on an event, so a test stands at
the moment a node is running rather than racing it.

Every route is asked from outside twice: as a member of the Workspace that owns the
Project and as a member of a Workspace that does not, which must be a 404 — the same
answer as for a Project that was never opened. Capability denials come from a role
that lacks the capability, and from a Personal Access Token whose scope leaves it
out, because effective permission is role ∩ PAT scope ∩ capability.

Nothing here sleeps: the moments a test waits for are a gate the runner opens, or a
frame the room sends once the row behind it is already written.
"""

import asyncio
from collections.abc import Iterator
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
from grafy_api.shared.settings import Settings
from grafy_client import wire
from grafy_client.errors import error_body
from grafy_core.domain.collaboration import (
    AddGraphCommand,
    InGraphCommand,
    RemoveGraphCommand,
    RemoveNodesCommand,
    UpdateNodeConfigurationCommand,
)
from grafy_core.domain.graph_documents import GraphDocument
from grafy_testkit.api.runs import (
    FLOW_GRAPH_ID,
    Room,
    RoomHarness,
    accepted_head,
    command_batch,
    integer_node,
    room_harness,
)
from grafy_testkit.api.sdk import TestSDK, sdk
from starlette.testclient import WebSocketDenialResponse

FIRST = "first"
SECOND = "second"
FRAME_LIMIT = 60


@pytest.fixture
def harness(tmp_path: Path, settings: Settings) -> Iterator[RoomHarness]:
    with room_harness(tmp_path, settings, concurrency=4) as live:
        yield live


@pytest.fixture
def api(harness: RoomHarness) -> TestSDK:
    return sdk(harness.client)


def start_run(
    api: TestSDK,
    harness: RoomHarness,
    project_id: UUID,
    node_id: str | None = None,
):
    targets = [] if node_id is None else [wire.RunTargetRequest(node_id=node_id)]
    return api.runs.start_run(
        workspace_id=harness.workspace_id,
        project_id=project_id,
        body=wire.StartRunRequest(graph_id=FLOW_GRAPH_ID, targets=targets),
    )


def active_run_ids(api: TestSDK, harness: RoomHarness, project_id: UUID) -> list[UUID]:
    response = api.runs.list_runs(
        workspace_id=harness.workspace_id, project_id=project_id, active=True
    )
    assert response.status_code == 200, response.text
    return [item.id for item in response.data.runs]


def instances_of(
    api: TestSDK,
    harness: RoomHarness,
    project_id: UUID,
    *,
    graph_id: str = FLOW_GRAPH_ID,
    headers: dict[str, str] | None = None,
) -> dict[str, wire.InstanceStateResponse]:
    response = api.runs.list_graph_instances(
        workspace_id=harness.workspace_id,
        project_id=project_id,
        graph_id=graph_id,
        headers=headers,
    )
    assert response.status_code == 200, response.text
    return {item.key.node_id: item for item in response.data.instances}


def instance_result(
    api: TestSDK,
    harness: RoomHarness,
    project_id: UUID,
    node_id: str,
    *,
    headers: dict[str, str] | None = None,
    call_path: tuple[str, ...] = (),
):
    return api.runs.get_instance_result(
        workspace_id=harness.workspace_id,
        project_id=project_id,
        graph_id=FLOW_GRAPH_ID,
        node_id=node_id,
        call_path=list(call_path),
        headers=headers,
    )


def wait_for_finished(
    websocket: Room, run_id: UUID, *, limit: int = FRAME_LIMIT
) -> str:
    """The status this Run ended with, taken from the frame that says so."""

    for _ in range(limit):
        message = websocket.next()
        if message["type"] == "run.finished" and message["run_id"] == str(run_id):
            return str(message["status"])
    raise AssertionError(f"run {run_id} never finished within {limit} frames")


# --- Starting a Run ----------------------------------------------------------


def test_start_run_records_the_demand_and_a_joining_room_sees_it_active(
    harness: RoomHarness, api: TestSDK
) -> None:
    project_id = harness.project_id

    started = start_run(api, harness, project_id, FIRST)
    assert started.status_code == 201, started.text
    run = started.data
    assert run.status == "running"
    assert run.graph_id == FLOW_GRAPH_ID
    assert run.project_id == project_id
    assert run.workspace_id == harness.workspace_id
    assert run.started_by_user_id == harness.cast.owner.id
    assert started.response.json()["targets"] == [{"node_id": FIRST, "call_path": []}]
    assert run.finished_at is None
    assert harness.runner.started(FIRST).wait(10)

    assert active_run_ids(api, harness, project_id) == [run.id]
    listed = api.runs.list_runs(
        workspace_id=harness.workspace_id, project_id=project_id
    )
    assert [item.id for item in listed.data.runs] == [run.id]
    one = api.runs.get_run(
        workspace_id=harness.workspace_id,
        project_id=project_id,
        run_id=run.id,
    )
    assert one.status_code == 200, one.text
    assert one.data.id == run.id

    # A participant that joined after the start still has to learn about it.
    with harness.open_room(project_id) as websocket:
        ready = websocket.expect("room.ready")
        assert [item["run_id"] for item in ready["active_runs"]] == [str(run.id)]
        summary = ready["active_runs"][0]
        assert summary["graph_id"] == FLOW_GRAPH_ID
        assert summary["targets"] == [{"node_id": FIRST, "call_path": []}]
        assert summary["starter"]["actor_id"] == str(harness.cast.owner.id)

        harness.runner.release(FIRST)
        assert wait_for_finished(websocket, run.id) == "succeeded"

    done = api.runs.get_run(
        workspace_id=harness.workspace_id,
        project_id=project_id,
        run_id=run.id,
    )
    assert done.data.status == "succeeded"
    assert done.data.finished_at is not None
    assert active_run_ids(api, harness, project_id) == []


def test_start_run_with_no_targets_demands_the_whole_graph(
    harness: RoomHarness, api: TestSDK
) -> None:
    project_id = harness.project_id

    assert start_run(api, harness, project_id).status_code == 201
    assert harness.runner.started(FIRST).wait(10)
    assert harness.runner.started(SECOND).wait(10)
    assert sorted(harness.runner.calls) == [FIRST, SECOND]


@pytest.mark.parametrize(
    ("payload", "code"),
    [
        ({"graph_id": "absent", "targets": []}, "unknown_graph"),
        (
            {"graph_id": FLOW_GRAPH_ID, "targets": [{"node_id": "nope"}]},
            "unknown_target",
        ),
    ],
)
def test_start_run_says_why_it_refused(
    harness: RoomHarness,
    api: TestSDK,
    payload: dict[str, Any],
    code: str,
) -> None:
    refused = api.raw.post(
        f"/v1/workspaces/{harness.workspace_id}/projects/{harness.project_id}/runs",
        json=payload,
    )
    assert refused.status_code == 422, refused.text
    detail = error_body(refused).detail
    assert isinstance(detail, dict)
    assert detail["code"] == code


def test_cancel_run_withdraws_its_own_demand_and_leaves_the_shared_computation(
    harness: RoomHarness, api: TestSDK
) -> None:
    """Two Runs demand one fingerprint; cancelling one must not stop the work.

    The cancelled Run still ends, because its own demand is gone. The computation the
    survivor needs is neither cancelled nor released until the test says so, and the
    survivor succeeds on the result that computation eventually stored.
    """

    project_id = harness.project_id

    first = start_run(api, harness, project_id, FIRST).data
    second = start_run(api, harness, project_id, FIRST).data
    assert first.id != second.id
    assert harness.runner.started(FIRST).wait(10)
    # One computation for one fingerprint, however many Runs asked for it.
    assert harness.runner.calls == [FIRST]
    assert active_run_ids(api, harness, project_id) == [second.id, first.id]

    with harness.open_room(project_id) as websocket:
        websocket.expect("room.ready")

        cancelled = api.runs.cancel_run(
            workspace_id=harness.workspace_id,
            project_id=project_id,
            run_id=first.id,
        )
        assert cancelled.status_code == 200, cancelled.text
        assert cancelled.data.status == "cancelled"
        assert active_run_ids(api, harness, project_id) == [second.id]

        # What the survivor still needs was never cancelled, and has not run to its
        # end: the cancel withdrew a demand, not a node.
        assert harness.runner.cancelled == []
        assert harness.runner.released == []

        harness.runner.release(FIRST)
        assert wait_for_finished(websocket, first.id) == "cancelled"
        assert wait_for_finished(websocket, second.id) == "succeeded"

    assert harness.runner.cancelled == []
    assert harness.runner.released == [FIRST]
    assert instances_of(api, harness, project_id)[FIRST].state == "fresh"


# --- Instance state and instance results -------------------------------------


def test_graph_instances_are_derived_and_move_with_the_computation(
    harness: RoomHarness, api: TestSDK
) -> None:
    project_id = harness.project_id

    initial = api.runs.list_graph_instances(
        workspace_id=harness.workspace_id,
        project_id=project_id,
        graph_id=FLOW_GRAPH_ID,
    )
    assert initial.status_code == 200, initial.text
    before = {item.key.node_id: item for item in initial.data.instances}
    assert sorted(before) == [FIRST, SECOND]
    assert before[FIRST].state == "stale"
    assert before[FIRST].last_result_fingerprint is None
    assert before[FIRST].error is None
    first_key = next(
        item["key"]
        for item in initial.response.json()["instances"]
        if item["key"]["node_id"] == FIRST
    )
    assert first_key == {
        "project_id": str(project_id),
        "graph_id": FLOW_GRAPH_ID,
        "call_path": [],
        "node_id": FIRST,
        "map_index": None,
    }

    started = start_run(api, harness, project_id, FIRST).data
    assert harness.runner.started(FIRST).wait(10)
    running = instances_of(api, harness, project_id)
    assert running[FIRST].state == "running"
    # The other node did not move: a Run is not a document edit.
    assert running[SECOND].state == "stale"
    assert running[SECOND].fingerprint == before[SECOND].fingerprint
    assert running[FIRST].fingerprint == before[FIRST].fingerprint

    with harness.open_room(project_id) as websocket:
        websocket.expect("room.ready")
        harness.runner.release(FIRST)
        assert wait_for_finished(websocket, started.id) == "succeeded"

    after = instances_of(api, harness, project_id)
    assert after[FIRST].state == "fresh"
    assert after[FIRST].last_result_fingerprint is not None

    result = instance_result(api, harness, project_id, FIRST)
    assert result.status_code == 200, result.text
    body = result.data
    batch = api.runs.get_instance_results(
        workspace_id=harness.workspace_id,
        project_id=project_id,
        body=wire.InstanceResultsRequest(
            graph_id=FLOW_GRAPH_ID, node_ids=[SECOND, FIRST]
        ),
    )
    assert batch.status_code == 200, batch.text
    second = instance_result(api, harness, project_id, SECOND)
    assert batch.response.json() == [second.response.json(), result.response.json()]
    assert body.instance.state == "fresh"
    assert body.result_fingerprint == after[FIRST].last_result_fingerprint
    assert body.created_at is not None
    # The output is addressed by the fingerprint it was computed for.
    assert body.outputs is not None
    output = body.outputs["result"]
    assert isinstance(output, wire.ArtifactRef)
    assert output.content_hash == body.result_fingerprint


def test_instance_result_reads_the_last_result_after_the_document_moved(
    harness: RoomHarness, api: TestSDK
) -> None:
    """A stale instance keeps showing what it last produced; that is the design."""

    project_id = harness.project_id
    started = start_run(api, harness, project_id, FIRST).data
    assert harness.runner.started(FIRST).wait(10)

    with harness.open_room(project_id) as websocket:
        websocket.expect("room.ready")
        stored_fingerprint = instances_of(api, harness, project_id)[FIRST].fingerprint

        harness.runner.release(FIRST)
        assert wait_for_finished(websocket, started.id) == "succeeded"

    stored = instance_result(api, harness, project_id, FIRST).data
    assert stored.instance.state == "fresh"

    with harness.open_room(project_id) as websocket:
        ready = websocket.expect("room.ready")
        websocket.send(
            command_batch(
                ready,
                [
                    InGraphCommand(
                        graph_id=FLOW_GRAPH_ID,
                        command=UpdateNodeConfigurationCommand(
                            node_id=FIRST,
                            field="value",
                            value=99,
                            expected_value=1,
                        ),
                    )
                ],
            )
        )
        websocket.until("project.command.accepted")
        websocket.until("instances.changed")

    after = instances_of(api, harness, project_id)[FIRST]
    assert after.state == "stale"
    assert after.fingerprint != stored_fingerprint

    single = instance_result(api, harness, project_id, FIRST)
    reread = single.data
    batch = api.runs.get_instance_results(
        workspace_id=harness.workspace_id,
        project_id=project_id,
        body=wire.InstanceResultsRequest(graph_id=FLOW_GRAPH_ID, node_ids=[FIRST]),
    )
    assert batch.response.json() == [single.response.json()]
    assert reread.instance.state == "stale"
    # The same result as before the edit, read through the instance's own pointer.
    assert reread.result_fingerprint == stored.result_fingerprint
    assert reread.outputs == stored.outputs


def test_reads_name_the_reason_they_refused(harness: RoomHarness, api: TestSDK) -> None:
    project_id = harness.project_id

    for ids in ([], [FIRST] * 101, [FIRST, "ghost"]):
        batch = api.raw.post(
            f"/v1/workspaces/{harness.workspace_id}/projects/{project_id}/instance-results",
            json={"graph_id": FLOW_GRAPH_ID, "node_ids": ids},
        )
        assert batch.status_code == 422, batch.text

    refused = api.raw.get(
        f"/v1/workspaces/{harness.workspace_id}/projects/{project_id}/instance-result"
        f"?graph_id={FLOW_GRAPH_ID}&node_id=ghost"
    )
    assert refused.status_code == 422, refused.text
    detail = error_body(refused).detail
    assert isinstance(detail, dict)
    assert detail["code"] == "unknown_target"

    refused_call_path = api.raw.get(
        f"/v1/workspaces/{harness.workspace_id}/projects/{project_id}/instance-result"
        f"?graph_id={FLOW_GRAPH_ID}&node_id={FIRST}&call_path=caller"
    )
    assert refused_call_path.status_code == 422, refused_call_path.text
    detail = error_body(refused_call_path).detail
    assert isinstance(detail, dict)
    assert detail["code"] == "unknown_target"

    # A Graph this Project does not hold has no instances, which is the same answer
    # an empty Graph gives: state is derived from instances that exist.
    empty = api.runs.list_graph_instances(
        workspace_id=harness.workspace_id, project_id=project_id, graph_id="absent"
    )
    assert empty.status_code == 200, empty.text
    assert empty.data.instances == []

    missing_run = api.raw.get(
        f"/v1/workspaces/{harness.workspace_id}/projects/{project_id}/runs/{UUID(int=9)}"
    )
    assert missing_run.status_code == 404, missing_run.text


# --- Tenancy: a Project of another Workspace is not here ---------------------


def test_a_project_is_only_ever_the_project_of_its_own_workspace(
    harness: RoomHarness, api: TestSDK
) -> None:
    """Both directions of the same rule, on every route.

    The actor belongs to both Workspaces, so a 404 here is an answer about the
    Project and not about membership: a Project is real, it just is not in the
    Workspace the URL named. The URL's Workspace is the tenancy boundary, whichever
    side is named.
    """

    ours = harness.project_id
    theirs = harness.foreign_project_id
    here = harness.workspace_id
    there = harness.foreign_workspace_id

    for workspace_id, project_id in ((there, ours), (here, theirs)):
        started = api.raw.post(
            f"/v1/workspaces/{workspace_id}/projects/{project_id}/runs",
            json={"graph_id": FLOW_GRAPH_ID, "targets": []},
        )
        assert started.status_code == 404, started.text
        assert (
            api.raw.get(
                f"/v1/workspaces/{workspace_id}/projects/{project_id}/runs"
            ).status_code
            == 404
        )
        assert (
            api.raw.get(
                f"/v1/workspaces/{workspace_id}/projects/{project_id}/runs?active=true"
            ).status_code
            == 404
        )
        assert (
            api.raw.get(
                f"/v1/workspaces/{workspace_id}/projects/{project_id}"
                f"/runs/{UUID(int=1)}"
            ).status_code
            == 404
        )
        assert (
            api.raw.post(
                f"/v1/workspaces/{workspace_id}/projects/{project_id}"
                f"/runs/{UUID(int=1)}/cancel"
            ).status_code
            == 404
        )
        assert (
            api.raw.get(
                f"/v1/workspaces/{workspace_id}/projects/{project_id}"
                f"/graphs/{FLOW_GRAPH_ID}/instances"
            ).status_code
            == 404
        )
        refused = api.raw.get(
            f"/v1/workspaces/{workspace_id}/projects/{project_id}/instance-result"
            f"?graph_id={FLOW_GRAPH_ID}&node_id={FIRST}"
        )
        assert refused.status_code == 404, refused.text

        with pytest.raises(WebSocketDenialResponse) as denial:
            with harness.connect_room(project_id, workspace_id=workspace_id):
                pass
        assert denial.value.status_code == 404, denial.value.text


# --- Capability --------------------------------------------------------------


def test_a_viewer_reads_runs_and_cannot_start_or_cancel(
    harness: RoomHarness, api: TestSDK
) -> None:
    project_id = harness.project_id
    started = start_run(api, harness, project_id, FIRST).data
    assert harness.runner.started(FIRST).wait(10)
    harness.as_user(harness.cast.viewer)

    listed = api.runs.list_runs(
        workspace_id=harness.workspace_id, project_id=project_id
    )
    assert listed.status_code == 200
    assert instances_of(api, harness, project_id)[FIRST].state == "running"
    assert instance_result(api, harness, project_id, FIRST).status_code == 200

    denied_start = api.raw.post(
        f"/v1/workspaces/{harness.workspace_id}/projects/{project_id}/runs",
        json={
            "graph_id": FLOW_GRAPH_ID,
            "targets": [{"node_id": SECOND}],
        },
    )
    assert denied_start.status_code == 403, denied_start.text
    assert error_body(denied_start).code == "identity.capability_denied"

    denied_cancel = api.raw.post(
        f"/v1/workspaces/{harness.workspace_id}/projects/{project_id}"
        f"/runs/{started.id}/cancel"
    )
    assert denied_cancel.status_code == 403, denied_cancel.text
    assert error_body(denied_cancel).code == "identity.capability_denied"

    harness.runner.release(FIRST)


def test_a_token_scope_without_view_runs_is_refused_the_run_reads(
    harness: RoomHarness, api: TestSDK
) -> None:
    """An owner's role is not a blanket grant when the credential is narrower."""

    project_id = harness.project_id
    headers = harness.bearer(harness.issue_token(["view_project", "view_artifacts"]))

    denied = api.raw.get(
        f"/v1/workspaces/{harness.workspace_id}/projects/{project_id}/runs",
        headers=headers,
    )
    assert denied.status_code == 403, denied.text
    denied_active = api.raw.get(
        f"/v1/workspaces/{harness.workspace_id}/projects/{project_id}/runs?active=true",
        headers=headers,
    )
    assert denied_active.status_code == 403, denied_active.text
    denied_instances = api.raw.get(
        f"/v1/workspaces/{harness.workspace_id}/projects/{project_id}"
        f"/graphs/{FLOW_GRAPH_ID}/instances",
        headers=headers,
    )
    assert denied_instances.status_code == 403, denied_instances.text


def test_a_token_scope_without_view_artifacts_is_refused_the_instance_result(
    harness: RoomHarness, api: TestSDK
) -> None:
    project_id = harness.project_id
    headers = harness.bearer(harness.issue_token(["view_project", "view_runs"]))

    assert (
        api.runs.list_runs(
            workspace_id=harness.workspace_id,
            project_id=project_id,
            headers=headers,
        )
    ).status_code == 200
    assert (
        api.runs.list_graph_instances(
            workspace_id=harness.workspace_id,
            project_id=project_id,
            graph_id=FLOW_GRAPH_ID,
            headers=headers,
        )
    ).status_code == 200

    batch = api.raw.post(
        f"/v1/workspaces/{harness.workspace_id}/projects/{project_id}/instance-results",
        json={"graph_id": FLOW_GRAPH_ID, "node_ids": [FIRST]},
        headers=headers,
    )
    assert batch.status_code == 403, batch.text

    denied = api.raw.get(
        f"/v1/workspaces/{harness.workspace_id}/projects/{project_id}/instance-result"
        f"?graph_id={FLOW_GRAPH_ID}&node_id={FIRST}",
        headers=headers,
    )
    assert denied.status_code == 403, denied.text


def test_a_token_scope_without_run_capabilities_is_refused_start_and_cancel(
    harness: RoomHarness, api: TestSDK
) -> None:
    project_id = harness.project_id
    start_only = harness.bearer(harness.issue_token(["view_project", "start_run"]))
    cancel_only = harness.bearer(harness.issue_token(["view_project", "cancel_run"]))

    assert (
        api.runs.start_run(
            workspace_id=harness.workspace_id,
            project_id=project_id,
            body=wire.StartRunRequest(
                graph_id=FLOW_GRAPH_ID,
                targets=[wire.RunTargetRequest(node_id=FIRST)],
            ),
            headers=start_only,
        )
    ).status_code == 201
    assert (
        api.raw.post(
            f"/v1/workspaces/{harness.workspace_id}/projects/{project_id}/runs",
            json={"graph_id": FLOW_GRAPH_ID, "targets": []},
            headers=cancel_only,
        )
    ).status_code == 403

    listed = api.runs.list_runs(
        workspace_id=harness.workspace_id, project_id=project_id
    ).data.runs
    assert len(listed) == 1
    refused_cancel = api.raw.post(
        f"/v1/workspaces/{harness.workspace_id}/projects/{project_id}"
        f"/runs/{listed[0].id}/cancel",
        headers=start_only,
    )
    assert refused_cancel.status_code == 403, refused_cancel.text

    accepted = api.runs.cancel_run(
        workspace_id=harness.workspace_id,
        project_id=project_id,
        run_id=listed[0].id,
    )
    assert accepted.status_code == 200, accepted.text
    harness.runner.release_everything()


# --- Instances follow the document -------------------------------------------


def test_an_added_graph_adds_an_instance_and_its_removal_removes_it(
    harness: RoomHarness, api: TestSDK
) -> None:
    """The way in is the way out: an instance that stops existing is removed."""

    project_id = harness.project_id
    with harness.open_room(project_id) as websocket:
        ready = websocket.expect("room.ready")
        assert sorted(item["node_id"] for item in ready["instances"]) == [
            FIRST,
            SECOND,
        ]

        websocket.send(
            command_batch(
                ready,
                [
                    AddGraphCommand(
                        graph_id="extra",
                        name="Graph extra",
                        document=GraphDocument(nodes=(integer_node("only"),)),
                    )
                ],
            )
        )
        added = websocket.until("project.command.accepted")
        changed = websocket.until("instances.changed")
        # The first publish this API owner owes this Project publishes everything it
        # derives: state is a diff against what was published, and nothing had been.
        assert {item["node_id"] for item in changed["changed"]} == {
            FIRST,
            SECOND,
            "only",
        }
        assert {item["graph_id"] for item in changed["changed"]} == {
            FLOW_GRAPH_ID,
            "extra",
        }
        assert all(item["state"] == "stale" for item in changed["changed"])
        assert changed["removed"] == []

        websocket.send(
            command_batch(
                accepted_head(added),
                [
                    InGraphCommand(
                        graph_id="extra",
                        command=RemoveNodesCommand(node_ids=("only",)),
                    )
                ],
            )
        )
        removed_batch = websocket.until("project.command.accepted")
        removed = websocket.until("instances.changed")
        assert [item["node_id"] for item in removed["removed"]] == ["only"]

        # Removing the Graph moves no instance: nothing was added, nothing changed
        # and nothing was left behind, so no delta is owed and none comes. What the
        # client can ask for is the read, and it answers with nothing.
        websocket.send(
            command_batch(
                accepted_head(removed_batch),
                [RemoveGraphCommand(graph_id="extra")],
            )
        )
        websocket.until("project.command.accepted")

    emptied = api.runs.list_graph_instances(
        workspace_id=harness.workspace_id, project_id=project_id, graph_id="extra"
    )
    assert emptied.status_code == 200, emptied.text
    assert emptied.data.instances == []


# --- The harness cannot outlive its own gates --------------------------------


def test_a_computation_dispatched_after_the_release_sweep_still_finishes(
    harness: RoomHarness, api: TestSDK
) -> None:
    """No gate is ever handed out shut once the harness is on its way out.

    ``room_harness`` opens every gate before it leaves, but the scheduler can still
    dispatch a queued computation during shutdown — withdrawing one Run frees a slot in
    ``concurrency`` for the next ready one — and a gate created at that moment used to be
    opened by nobody. A shut gate is a worker thread parked in ``Event.wait``, which no
    cancellation reaches, and the loop that owns it pays for it on the way out.
    """

    project_id = harness.project_id
    harness.runner.release_everything()

    with harness.open_room(project_id) as websocket:
        websocket.expect("room.ready")
        started = start_run(api, harness, project_id, FIRST)
        assert started.status_code == 201, started.text
        run_id = started.data.id

        assert wait_for_finished(websocket, run_id) == "succeeded"

    assert harness.runner.released == [FIRST]


def _is_publish(task: asyncio.Task[None]) -> bool:
    """Whether this task is the run service deriving instance state for a Project."""

    return getattr(task.get_coro(), "__qualname__", "").endswith("_drain_publishes")


def test_closing_the_run_service_never_cancels_a_publish_that_is_working(
    harness: RoomHarness,
    api: TestSDK,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A publish holds a database connection; tearing it out loses it.

    `close()` used to cancel the publish tasks it had collected and then wait for them. A
    task cancelled inside SQLAlchemy's `greenlet_spawn` cannot return its connection: the
    pool's terminate fails with the same `CancelledError`, the aiosqlite worker sits at
    `tx.get()` for ever, and the next checkout from that pool is a request that never
    returns. A CI job died with its test thread parked in `Future.result()` on exactly such
    a request, one line after `Exception terminating connection`.

    Shutdown therefore waits. The derivation is the event: it is released by the test, so
    the only way it can fail to finish is by being cancelled.
    """

    project_id = harness.project_id
    started = start_run(api, harness, project_id)
    assert started.status_code == 201, started.text
    assert harness.runner.started(FIRST).wait(10)
    run_id = started.data.id

    async def test_it() -> None:
        service = harness.resources.runs
        key = (harness.workspace_id, project_id)
        runtime = service._projects.active[key]  # pyright: ignore[reportPrivateUsage]  # shutdown is the subject

        owed = runtime.publish_task
        if owed is not None:
            # Failure guard, not the mechanism: whatever the Run already owed is published
            # before the derivation is installed, so the pass below can only be this test's.
            await asyncio.wait_for(asyncio.wait({owed}), timeout=5)

        deriving = asyncio.Event()
        let_it_finish = asyncio.Event()
        torn_out: list[str] = []

        async def derive(_runtime: object) -> None:
            deriving.set()
            try:
                await let_it_finish.wait()
            except asyncio.CancelledError:
                torn_out.append(
                    "the derivation was cancelled while it held the session"
                )
                raise

        monkeypatch.setattr(service._publisher, "_publish", derive)  # pyright: ignore[reportPrivateUsage]
        service._publisher.transition_moved(runtime)  # pyright: ignore[reportPrivateUsage]  # how a publish begins
        await deriving.wait()
        watched = service._watchers.active[run_id]  # pyright: ignore[reportPrivateUsage]  # close() is what clears it

        closing = asyncio.create_task(service.close())
        let_it_finish.set()
        await closing

        assert torn_out == []
        # The same rule covers the Run's watcher: it writes the Run's finish, so tearing it
        # out of that write loses a connection the same way. Ending the Run is what stops it.
        assert watched.task.done()
        assert not watched.task.cancelled(), (
            "closing tore the watcher out of the finish"
        )

    assert harness.client.portal is not None
    harness.client.portal.call(test_it)


def test_a_transition_announced_while_closing_asks_for_no_publish(
    harness: RoomHarness, api: TestSDK
) -> None:
    """A shutdown must not leave a task that outlives the database it writes to.

    Withdrawing a Run moves computation states and every moved state announces itself. An
    announcement honoured after `close()` had collected the tasks it was meant to collect
    would start a publish over a database the lifespan disposes next, on a loop somebody is
    waiting to close, and nobody would hold the task.

    It is measurable straight off the service: withdrawing a Run during `close()` announces
    transitions through the listener the scheduler already holds, and the task that follows
    is created after the sweep that was meant to collect it. Before this was gated, closing
    left exactly that behind — a `_drain_publishes` task, pending, with a different identity
    than the one `close()` had waited for.
    """

    project_id = harness.project_id
    started = start_run(api, harness, project_id)
    assert started.status_code == 201, started.text
    assert harness.runner.started(FIRST).wait(10)

    async def test_it() -> None:
        service = harness.resources.runs
        runtime = service._projects.active[(harness.workspace_id, project_id)]  # pyright: ignore[reportPrivateUsage]  # shutdown is the subject
        owed = runtime.publish_task
        await service.close()

        live = [
            t
            for t in asyncio.all_tasks()
            if t is not asyncio.current_task() and not t.done()
        ]
        assert owed is None or owed.done(), (
            "close() returned with its publish still running"
        )
        assert [t for t in live if _is_publish(t)] == [], (
            "closing the run service left a publish task nobody holds"
        )

        asked_for_before = runtime.publish_task
        service._publisher.transition_moved(runtime)  # pyright: ignore[reportPrivateUsage]  # the announcement under test

        assert runtime.publish_task is asked_for_before, (
            "a transition announced after closing started a publish"
        )

    assert harness.client.portal is not None
    harness.client.portal.call(test_it)
