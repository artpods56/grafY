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
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

import pytest
from grafy_client import wire
from grafy_client.errors import error_body
from grafy_core.domain.collaboration import (
    AddGraphCommand,
    InGraphCommand,
    RemoveGraphCommand,
    RemoveNodesCommand,
    UpdateNodeConfigurationCommand,
)
from grafy_core.domain.graph_documents import GraphDocument, GraphNode, GraphPoint
from grafy_testkit.api.runs import (
    FLOW_GRAPH_ID,
    OPERATOR_ID,
    OPERATOR_VERSION,
    Room,
    RoomHarness,
    accepted_head,
    command_batch,
)
from starlette.testclient import WebSocketDenialResponse

FIRST = "first"
SECOND = "second"
FRAME_LIMIT = 60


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
    project_room: RoomHarness,
) -> None:
    api = project_room.api
    project_id = project_room.project_id

    started = api.runs.start_run(
        workspace_id=project_room.workspace_id,
        project_id=project_id,
        body=wire.StartRunRequest(
            graph_id=FLOW_GRAPH_ID, targets=[wire.RunTargetRequest(node_id=FIRST)]
        ),
    )
    assert started.status_code == 201, started.text
    run = started.data
    assert run.status == "running"
    assert run.graph_id == FLOW_GRAPH_ID
    assert run.project_id == project_id
    assert run.workspace_id == project_room.workspace_id
    assert run.started_by_user_id == project_room.cast.owner.id
    assert started.response.json()["targets"] == [{"node_id": FIRST, "call_path": []}]
    assert run.finished_at is None

    run_started = project_room.runner.started(FIRST).wait(10)

    assert run_started

    active_response = api.runs.list_runs(
        workspace_id=project_room.workspace_id, project_id=project_id, active=True
    )
    assert active_response.status_code == 200, active_response.text
    active = [item.id for item in active_response.data.runs]

    assert active == [run.id]
    listed = api.runs.list_runs(
        workspace_id=project_room.workspace_id, project_id=project_id
    )
    assert [item.id for item in listed.data.runs] == [run.id]
    one = api.runs.get_run(
        workspace_id=project_room.workspace_id,
        project_id=project_id,
        run_id=run.id,
    )
    assert one.status_code == 200, one.text
    assert one.data.id == run.id

    # A participant that joined after the start still has to learn about it.
    with project_room.open_room(project_id) as websocket:
        ready = websocket.expect("room.ready")
        assert [item["run_id"] for item in ready["active_runs"]] == [str(run.id)]
        summary = ready["active_runs"][0]
        assert summary["graph_id"] == FLOW_GRAPH_ID
        assert summary["targets"] == [{"node_id": FIRST, "call_path": []}]
        assert summary["starter"]["actor_id"] == str(project_room.cast.owner.id)

        project_room.runner.release(FIRST)
        outcome = wait_for_finished(websocket, run.id)

        assert outcome == "succeeded"

    done = api.runs.get_run(
        workspace_id=project_room.workspace_id,
        project_id=project_id,
        run_id=run.id,
    )
    assert done.data.status == "succeeded"
    assert done.data.finished_at is not None
    active_response = api.runs.list_runs(
        workspace_id=project_room.workspace_id, project_id=project_id, active=True
    )
    assert active_response.status_code == 200, active_response.text
    active = [item.id for item in active_response.data.runs]

    assert active == []


def test_start_run_with_no_targets_demands_the_whole_graph(
    project_room: RoomHarness,
) -> None:
    api = project_room.api
    project_id = project_room.project_id

    started = api.runs.start_run(
        workspace_id=project_room.workspace_id,
        project_id=project_id,
        body=wire.StartRunRequest(graph_id=FLOW_GRAPH_ID, targets=[]),
    )
    first_started = project_room.runner.started(FIRST).wait(10)
    second_started = project_room.runner.started(SECOND).wait(10)

    assert started.status_code == 201
    assert first_started
    assert second_started
    assert sorted(project_room.runner.calls) == [FIRST, SECOND]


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
    project_room: RoomHarness,
    payload: dict[str, Any],
    code: str,
) -> None:
    api = project_room.api
    refused = api.raw.post(
        f"/v1/workspaces/{project_room.workspace_id}/projects/{project_room.project_id}/runs",
        json=payload,
    )
    assert refused.status_code == 422, refused.text
    body = error_body(refused)
    assert body.model_extra is not None
    assert body.model_extra["rejection_code"] == code


def test_cancel_run_withdraws_its_own_demand_and_leaves_the_shared_computation(
    project_room: RoomHarness,
) -> None:
    """Two Runs demand one fingerprint; cancelling one must not stop the work.

    The cancelled Run still ends, because its own demand is gone. The computation the
    survivor needs is neither cancelled nor released until the test says so, and the
    survivor succeeds on the result that computation eventually stored.
    """

    api = project_room.api
    project_id = project_room.project_id

    first = api.runs.start_run(
        workspace_id=project_room.workspace_id,
        project_id=project_id,
        body=wire.StartRunRequest(
            graph_id=FLOW_GRAPH_ID, targets=[wire.RunTargetRequest(node_id=FIRST)]
        ),
    ).data
    second = api.runs.start_run(
        workspace_id=project_room.workspace_id,
        project_id=project_id,
        body=wire.StartRunRequest(
            graph_id=FLOW_GRAPH_ID, targets=[wire.RunTargetRequest(node_id=FIRST)]
        ),
    ).data
    assert first.id != second.id

    run_started = project_room.runner.started(FIRST).wait(10)

    assert run_started
    # One computation for one fingerprint, however many Runs asked for it.
    assert project_room.runner.calls == [FIRST]
    active_response = api.runs.list_runs(
        workspace_id=project_room.workspace_id, project_id=project_id, active=True
    )
    assert active_response.status_code == 200, active_response.text
    active = [item.id for item in active_response.data.runs]

    assert active == [second.id, first.id]

    with project_room.open_room(project_id) as websocket:
        websocket.expect("room.ready")

        cancelled = api.runs.cancel_run(
            workspace_id=project_room.workspace_id,
            project_id=project_id,
            run_id=first.id,
        )
        assert cancelled.status_code == 200, cancelled.text
        assert cancelled.data.status == "cancelled"
        active_response = api.runs.list_runs(
            workspace_id=project_room.workspace_id, project_id=project_id, active=True
        )
        assert active_response.status_code == 200, active_response.text
        active = [item.id for item in active_response.data.runs]

        assert active == [second.id]

        # What the survivor still needs was never cancelled, and has not run to its
        # end: the cancel withdrew a demand, not a node.
        assert project_room.runner.cancelled == []
        assert project_room.runner.released == []

        project_room.runner.release(FIRST)
        outcome = wait_for_finished(websocket, first.id)

        assert outcome == "cancelled"
        outcome = wait_for_finished(websocket, second.id)

        assert outcome == "succeeded"

    assert project_room.runner.cancelled == []
    assert project_room.runner.released == [FIRST]
    instances_response = api.runs.list_graph_instances(
        workspace_id=project_room.workspace_id,
        project_id=project_id,
        graph_id=FLOW_GRAPH_ID,
        headers=None,
    )
    assert instances_response.status_code == 200, instances_response.text
    instances = {item.key.node_id: item for item in instances_response.data.instances}

    assert instances[FIRST].state == "fresh"


# --- Instance state and instance results -------------------------------------


def test_graph_instances_are_derived_and_move_with_the_computation(
    project_room: RoomHarness,
) -> None:
    api = project_room.api
    project_id = project_room.project_id

    initial = api.runs.list_graph_instances(
        workspace_id=project_room.workspace_id,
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

    started = api.runs.start_run(
        workspace_id=project_room.workspace_id,
        project_id=project_id,
        body=wire.StartRunRequest(
            graph_id=FLOW_GRAPH_ID, targets=[wire.RunTargetRequest(node_id=FIRST)]
        ),
    ).data

    run_started = project_room.runner.started(FIRST).wait(10)

    assert run_started
    running_response = api.runs.list_graph_instances(
        workspace_id=project_room.workspace_id,
        project_id=project_id,
        graph_id=FLOW_GRAPH_ID,
        headers=None,
    )
    assert running_response.status_code == 200, running_response.text
    running = {item.key.node_id: item for item in running_response.data.instances}
    assert running[FIRST].state == "running"
    # The other node did not move: a Run is not a document edit.
    assert running[SECOND].state == "stale"
    assert running[SECOND].fingerprint == before[SECOND].fingerprint
    assert running[FIRST].fingerprint == before[FIRST].fingerprint

    with project_room.open_room(project_id) as websocket:
        websocket.expect("room.ready")
        project_room.runner.release(FIRST)
        outcome = wait_for_finished(websocket, started.id)

        assert outcome == "succeeded"

    after_response = api.runs.list_graph_instances(
        workspace_id=project_room.workspace_id,
        project_id=project_id,
        graph_id=FLOW_GRAPH_ID,
        headers=None,
    )
    assert after_response.status_code == 200, after_response.text
    after = {item.key.node_id: item for item in after_response.data.instances}
    assert after[FIRST].state == "fresh"
    assert after[FIRST].last_result_fingerprint is not None

    result = api.runs.get_instance_result(
        workspace_id=project_room.workspace_id,
        project_id=project_id,
        graph_id=FLOW_GRAPH_ID,
        node_id=FIRST,
        call_path=[],
    )
    assert result.status_code == 200, result.text
    body = result.data
    batch = api.runs.get_instance_results(
        workspace_id=project_room.workspace_id,
        project_id=project_id,
        body=wire.InstanceResultsRequest(
            graph_id=FLOW_GRAPH_ID, node_ids=[SECOND, FIRST, FIRST]
        ),
    )
    assert batch.status_code == 200, batch.text
    second = api.runs.get_instance_result(
        workspace_id=project_room.workspace_id,
        project_id=project_id,
        graph_id=FLOW_GRAPH_ID,
        node_id=SECOND,
        call_path=[],
    )
    assert batch.response.json() == [
        second.response.json(),
        result.response.json(),
        result.response.json(),
    ]
    assert body.instance.state == "fresh"
    assert body.result_fingerprint == after[FIRST].last_result_fingerprint
    assert body.created_at is not None
    # The output is addressed by the fingerprint it was computed for.
    assert body.outputs is not None
    output = body.outputs["result"]
    assert isinstance(output, wire.ArtifactRef)
    assert output.content_hash == body.result_fingerprint


def test_restoring_a_project_keeps_its_run_result(project_room: RoomHarness) -> None:
    api = project_room.api
    workspace_id = project_room.workspace_id
    project_id = project_room.project_id
    with project_room.open_room(project_id) as websocket:
        websocket.expect("room.ready")
        started = api.runs.start_run(
            workspace_id=workspace_id,
            project_id=project_id,
            body=wire.StartRunRequest(
                graph_id=FLOW_GRAPH_ID, targets=[wire.RunTargetRequest(node_id=FIRST)]
            ),
        ).data
        project_room.runner.release(FIRST)
        outcome = wait_for_finished(websocket, started.id)
        assert outcome == "succeeded"
    before = api.runs.get_instance_result(
        workspace_id=workspace_id,
        project_id=project_id,
        graph_id=FLOW_GRAPH_ID,
        node_id=FIRST,
        call_path=[],
    ).data
    head = api.projects.get_project_head(
        workspace_id=workspace_id, project_id=project_id
    ).data

    api.projects.delete_project(
        workspace_id=workspace_id,
        project_id=project_id,
        expected_room_epoch=head.room_epoch,
        expected_sequence=head.collaboration_sequence,
    )
    api.projects.restore_project_from_trash(
        workspace_id=workspace_id, project_id=project_id
    )
    after = api.runs.get_instance_result(
        workspace_id=workspace_id,
        project_id=project_id,
        graph_id=FLOW_GRAPH_ID,
        node_id=FIRST,
        call_path=[],
    ).data

    assert after == before


def test_instance_result_reads_the_last_result_after_the_document_moved(
    project_room: RoomHarness,
) -> None:
    """A stale instance keeps showing what it last produced; that is the design."""

    api = project_room.api
    project_id = project_room.project_id
    started = api.runs.start_run(
        workspace_id=project_room.workspace_id,
        project_id=project_id,
        body=wire.StartRunRequest(
            graph_id=FLOW_GRAPH_ID, targets=[wire.RunTargetRequest(node_id=FIRST)]
        ),
    ).data

    run_started = project_room.runner.started(FIRST).wait(10)

    assert run_started

    with project_room.open_room(project_id) as websocket:
        websocket.expect("room.ready")
        stored_fingerprint_response = api.runs.list_graph_instances(
            workspace_id=project_room.workspace_id,
            project_id=project_id,
            graph_id=FLOW_GRAPH_ID,
            headers=None,
        )
        assert stored_fingerprint_response.status_code == 200, (
            stored_fingerprint_response.text
        )
        stored_fingerprint = {
            item.key.node_id: item
            for item in stored_fingerprint_response.data.instances
        }[FIRST].fingerprint

        project_room.runner.release(FIRST)
        outcome = wait_for_finished(websocket, started.id)

        assert outcome == "succeeded"

    stored = api.runs.get_instance_result(
        workspace_id=project_room.workspace_id,
        project_id=project_id,
        graph_id=FLOW_GRAPH_ID,
        node_id=FIRST,
        call_path=[],
    ).data
    assert stored.instance.state == "fresh"

    with project_room.open_room(project_id) as websocket:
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

    after_response = api.runs.list_graph_instances(
        workspace_id=project_room.workspace_id,
        project_id=project_id,
        graph_id=FLOW_GRAPH_ID,
        headers=None,
    )
    assert after_response.status_code == 200, after_response.text
    after = {item.key.node_id: item for item in after_response.data.instances}[FIRST]
    assert after.state == "stale"
    assert after.fingerprint != stored_fingerprint

    single = api.runs.get_instance_result(
        workspace_id=project_room.workspace_id,
        project_id=project_id,
        graph_id=FLOW_GRAPH_ID,
        node_id=FIRST,
        call_path=[],
    )
    reread = single.data
    batch = api.runs.get_instance_results(
        workspace_id=project_room.workspace_id,
        project_id=project_id,
        body=wire.InstanceResultsRequest(graph_id=FLOW_GRAPH_ID, node_ids=[FIRST]),
    )
    assert batch.response.json() == [single.response.json()]
    assert reread.instance.state == "stale"
    # The same result as before the edit, read through the instance's own pointer.
    assert reread.result_fingerprint == stored.result_fingerprint
    assert reread.outputs == stored.outputs


def test_reads_name_the_reason_they_refused(project_room: RoomHarness) -> None:
    api = project_room.api
    project_id = project_room.project_id

    for ids in ([], [FIRST] * 101, [FIRST, "ghost"]):
        batch = api.raw.post(
            f"/v1/workspaces/{project_room.workspace_id}/projects/{project_id}/instance-results",
            json={"graph_id": FLOW_GRAPH_ID, "node_ids": ids},
        )
        assert batch.status_code == 422, batch.text

    refused = api.raw.get(
        f"/v1/workspaces/{project_room.workspace_id}/projects/{project_id}/instance-result"
        f"?graph_id={FLOW_GRAPH_ID}&node_id=ghost"
    )
    assert refused.status_code == 422, refused.text
    body = error_body(refused)
    assert body.model_extra is not None
    assert body.model_extra["rejection_code"] == "unknown_target"

    refused_call_path = api.raw.get(
        f"/v1/workspaces/{project_room.workspace_id}/projects/{project_id}/instance-result"
        f"?graph_id={FLOW_GRAPH_ID}&node_id={FIRST}&call_path=caller"
    )
    assert refused_call_path.status_code == 422, refused_call_path.text
    body = error_body(refused_call_path)
    assert body.model_extra is not None
    assert body.model_extra["rejection_code"] == "unknown_target"

    # A Graph this Project does not hold has no instances, which is the same answer
    # an empty Graph gives: state is derived from instances that exist.
    empty = api.runs.list_graph_instances(
        workspace_id=project_room.workspace_id, project_id=project_id, graph_id="absent"
    )
    assert empty.status_code == 200, empty.text
    assert empty.data.instances == []

    missing_run = api.raw.get(
        f"/v1/workspaces/{project_room.workspace_id}/projects/{project_id}/runs/{UUID(int=9)}"
    )
    assert missing_run.status_code == 404, missing_run.text


# --- Tenancy: a Project of another Workspace is not here ---------------------


def test_a_project_is_only_ever_the_project_of_its_own_workspace(
    project_room: RoomHarness,
) -> None:
    """Both directions of the same rule, on every route.

    The actor belongs to both Workspaces, so a 404 here is an answer about the
    Project and not about membership: a Project is real, it just is not in the
    Workspace the URL named. The URL's Workspace is the tenancy boundary, whichever
    side is named.
    """

    api = project_room.api
    ours = project_room.project_id
    theirs = project_room.foreign_project_id
    here = project_room.workspace_id
    there = project_room.foreign_workspace_id

    for workspace_id, project_id in ((there, ours), (here, theirs)):
        started = api.raw.post(
            f"/v1/workspaces/{workspace_id}/projects/{project_id}/runs",
            json={"graph_id": FLOW_GRAPH_ID, "targets": []},
        )
        assert started.status_code == 404, started.text

        missing_runs = api.raw.get(
            f"/v1/workspaces/{workspace_id}/projects/{project_id}/runs"
        )
        missing_active = api.raw.get(
            f"/v1/workspaces/{workspace_id}/projects/{project_id}/runs?active=true"
        )
        missing_detail = api.raw.get(
            f"/v1/workspaces/{workspace_id}/projects/{project_id}/runs/{UUID(int=1)}"
        )
        missing_cancel = api.raw.post(
            f"/v1/workspaces/{workspace_id}/projects/{project_id}"
            f"/runs/{UUID(int=1)}/cancel"
        )
        missing_instances = api.raw.get(
            f"/v1/workspaces/{workspace_id}/projects/{project_id}"
            f"/graphs/{FLOW_GRAPH_ID}/instances"
        )

        assert missing_runs.status_code == 404
        assert missing_active.status_code == 404
        assert missing_detail.status_code == 404
        assert missing_cancel.status_code == 404
        assert missing_instances.status_code == 404
        refused = api.raw.get(
            f"/v1/workspaces/{workspace_id}/projects/{project_id}/instance-result"
            f"?graph_id={FLOW_GRAPH_ID}&node_id={FIRST}"
        )
        assert refused.status_code == 404, refused.text

        with pytest.raises(WebSocketDenialResponse) as denial:
            with project_room.connect_room(project_id, workspace_id=workspace_id):
                pass
        assert denial.value.status_code == 404, denial.value.text


# --- Capability --------------------------------------------------------------


def test_a_viewer_reads_runs_and_cannot_start_or_cancel(
    project_room: RoomHarness,
) -> None:
    api = project_room.api
    project_id = project_room.project_id
    started = api.runs.start_run(
        workspace_id=project_room.workspace_id,
        project_id=project_id,
        body=wire.StartRunRequest(
            graph_id=FLOW_GRAPH_ID, targets=[wire.RunTargetRequest(node_id=FIRST)]
        ),
    ).data

    run_started = project_room.runner.started(FIRST).wait(10)

    assert run_started
    project_room.as_user(project_room.cast.viewer)

    listed = api.runs.list_runs(
        workspace_id=project_room.workspace_id, project_id=project_id
    )
    assert listed.status_code == 200
    instances_response = api.runs.list_graph_instances(
        workspace_id=project_room.workspace_id,
        project_id=project_id,
        graph_id=FLOW_GRAPH_ID,
        headers=None,
    )
    assert instances_response.status_code == 200, instances_response.text
    instances = {item.key.node_id: item for item in instances_response.data.instances}
    result = api.runs.get_instance_result(
        workspace_id=project_room.workspace_id,
        project_id=project_id,
        graph_id=FLOW_GRAPH_ID,
        node_id=FIRST,
        call_path=[],
    )

    assert instances[FIRST].state == "running"
    assert result.status_code == 200

    denied_start = api.raw.post(
        f"/v1/workspaces/{project_room.workspace_id}/projects/{project_id}/runs",
        json={
            "graph_id": FLOW_GRAPH_ID,
            "targets": [{"node_id": SECOND}],
        },
    )
    assert denied_start.status_code == 403, denied_start.text
    assert error_body(denied_start).code == "identity.capability_denied"

    denied_cancel = api.raw.post(
        f"/v1/workspaces/{project_room.workspace_id}/projects/{project_id}"
        f"/runs/{started.id}/cancel"
    )
    assert denied_cancel.status_code == 403, denied_cancel.text
    assert error_body(denied_cancel).code == "identity.capability_denied"

    project_room.runner.release(FIRST)


def test_a_token_scope_without_view_runs_is_refused_the_run_reads(
    project_room: RoomHarness,
) -> None:
    """An owner's role is not a blanket grant when the credential is narrower."""

    api = project_room.api
    project_id = project_room.project_id
    headers_response = project_room.api.workspaces.create_personal_access_token(
        workspace_id=project_room.workspace_id,
        body=wire.PersonalAccessTokenCreateRequest(
            label="run-route-scope",
            scopes=["view_project", "view_artifacts"],
            expires_at=datetime.now(UTC) + timedelta(hours=1),
        ),
    )
    assert headers_response.status_code == 201, headers_response.text
    headers = project_room.bearer(headers_response.data.token)

    denied = api.raw.get(
        f"/v1/workspaces/{project_room.workspace_id}/projects/{project_id}/runs",
        headers=headers,
    )
    assert denied.status_code == 403, denied.text
    denied_active = api.raw.get(
        f"/v1/workspaces/{project_room.workspace_id}/projects/{project_id}/runs?active=true",
        headers=headers,
    )
    assert denied_active.status_code == 403, denied_active.text
    denied_instances = api.raw.get(
        f"/v1/workspaces/{project_room.workspace_id}/projects/{project_id}"
        f"/graphs/{FLOW_GRAPH_ID}/instances",
        headers=headers,
    )
    assert denied_instances.status_code == 403, denied_instances.text


def test_a_token_scope_without_view_artifacts_is_refused_the_instance_result(
    project_room: RoomHarness,
) -> None:
    api = project_room.api
    project_id = project_room.project_id
    headers_response = project_room.api.workspaces.create_personal_access_token(
        workspace_id=project_room.workspace_id,
        body=wire.PersonalAccessTokenCreateRequest(
            label="run-route-scope",
            scopes=["view_project", "view_runs"],
            expires_at=datetime.now(UTC) + timedelta(hours=1),
        ),
    )
    assert headers_response.status_code == 201, headers_response.text
    headers = project_room.bearer(headers_response.data.token)

    allowed_runs = api.runs.list_runs(
        workspace_id=project_room.workspace_id,
        project_id=project_id,
        headers=headers,
    )
    allowed_instances = api.runs.list_graph_instances(
        workspace_id=project_room.workspace_id,
        project_id=project_id,
        graph_id=FLOW_GRAPH_ID,
        headers=headers,
    )

    assert allowed_runs.status_code == 200
    assert allowed_instances.status_code == 200

    batch = api.raw.post(
        f"/v1/workspaces/{project_room.workspace_id}/projects/{project_id}/instance-results",
        json={"graph_id": FLOW_GRAPH_ID, "node_ids": [FIRST]},
        headers=headers,
    )
    assert batch.status_code == 403, batch.text

    denied = api.raw.get(
        f"/v1/workspaces/{project_room.workspace_id}/projects/{project_id}/instance-result"
        f"?graph_id={FLOW_GRAPH_ID}&node_id={FIRST}",
        headers=headers,
    )
    assert denied.status_code == 403, denied.text


def test_a_token_scope_without_run_capabilities_is_refused_start_and_cancel(
    project_room: RoomHarness,
) -> None:
    api = project_room.api
    project_id = project_room.project_id
    start_only_response = project_room.api.workspaces.create_personal_access_token(
        workspace_id=project_room.workspace_id,
        body=wire.PersonalAccessTokenCreateRequest(
            label="run-route-scope",
            scopes=["view_project", "start_run"],
            expires_at=datetime.now(UTC) + timedelta(hours=1),
        ),
    )
    assert start_only_response.status_code == 201, start_only_response.text
    start_only = project_room.bearer(start_only_response.data.token)
    cancel_only_response = project_room.api.workspaces.create_personal_access_token(
        workspace_id=project_room.workspace_id,
        body=wire.PersonalAccessTokenCreateRequest(
            label="run-route-scope",
            scopes=["view_project", "cancel_run"],
            expires_at=datetime.now(UTC) + timedelta(hours=1),
        ),
    )
    assert cancel_only_response.status_code == 201, cancel_only_response.text
    cancel_only = project_room.bearer(cancel_only_response.data.token)

    admitted = api.runs.start_run(
        workspace_id=project_room.workspace_id,
        project_id=project_id,
        body=wire.StartRunRequest(
            graph_id=FLOW_GRAPH_ID,
            targets=[wire.RunTargetRequest(node_id=FIRST)],
        ),
        headers=start_only,
    )
    refused = api.raw.post(
        f"/v1/workspaces/{project_room.workspace_id}/projects/{project_id}/runs",
        json={"graph_id": FLOW_GRAPH_ID, "targets": []},
        headers=cancel_only,
    )

    assert admitted.status_code == 201
    assert refused.status_code == 403

    listed = api.runs.list_runs(
        workspace_id=project_room.workspace_id, project_id=project_id
    ).data.runs
    assert len(listed) == 1
    refused_cancel = api.raw.post(
        f"/v1/workspaces/{project_room.workspace_id}/projects/{project_id}"
        f"/runs/{listed[0].id}/cancel",
        headers=start_only,
    )
    assert refused_cancel.status_code == 403, refused_cancel.text

    accepted = api.runs.cancel_run(
        workspace_id=project_room.workspace_id,
        project_id=project_id,
        run_id=listed[0].id,
    )
    assert accepted.status_code == 200, accepted.text
    project_room.runner.release_everything()


# --- Instances follow the document -------------------------------------------


def test_an_added_graph_adds_an_instance_and_its_removal_removes_it(
    project_room: RoomHarness,
) -> None:
    """The way in is the way out: an instance that stops existing is removed."""

    api = project_room.api
    project_id = project_room.project_id
    with project_room.open_room(project_id) as websocket:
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
                        document=GraphDocument(
                            nodes=(
                                GraphNode(
                                    kind="builtin",
                                    id="only",
                                    operator_id=OPERATOR_ID,
                                    operator_version=OPERATOR_VERSION,
                                    config={"value": 1},
                                    position=GraphPoint(x=0.0, y=0.0),
                                ),
                            )
                        ),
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
        workspace_id=project_room.workspace_id, project_id=project_id, graph_id="extra"
    )
    assert emptied.status_code == 200, emptied.text
    assert emptied.data.instances == []


# --- The harness cannot outlive its own gates --------------------------------


def test_a_computation_dispatched_after_the_release_sweep_still_finishes(
    project_room: RoomHarness,
) -> None:
    """No gate is ever handed out shut once room teardown starts.

    ``room_harness`` opens every gate before it leaves, but the scheduler can still
    dispatch a queued computation during shutdown — withdrawing one Run frees a slot in
    ``concurrency`` for the next ready one — and a gate created at that moment used to be
    opened by nobody. A shut gate is a worker thread parked in ``Event.wait``, which no
    cancellation reaches, and the loop that owns it pays for it on the way out.
    """

    api = project_room.api
    project_id = project_room.project_id
    project_room.runner.release_everything()

    with project_room.open_room(project_id) as websocket:
        websocket.expect("room.ready")
        started = api.runs.start_run(
            workspace_id=project_room.workspace_id,
            project_id=project_id,
            body=wire.StartRunRequest(
                graph_id=FLOW_GRAPH_ID, targets=[wire.RunTargetRequest(node_id=FIRST)]
            ),
        )
        assert started.status_code == 201, started.text
        run_id = started.data.id

        outcome = wait_for_finished(websocket, run_id)

        assert outcome == "succeeded"

    assert project_room.runner.released == [FIRST]


def _is_publish(task: asyncio.Task[None]) -> bool:
    """Whether this task is the run service deriving instance state for a Project."""

    return getattr(task.get_coro(), "__qualname__", "").endswith("_drain_publishes")


def test_closing_the_run_service_never_cancels_a_publish_that_is_working(
    project_room: RoomHarness,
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

    api = project_room.api
    project_id = project_room.project_id
    started = api.runs.start_run(
        workspace_id=project_room.workspace_id,
        project_id=project_id,
        body=wire.StartRunRequest(graph_id=FLOW_GRAPH_ID, targets=[]),
    )
    assert started.status_code == 201, started.text

    run_started = project_room.runner.started(FIRST).wait(10)

    assert run_started
    run_id = started.data.id

    async def test_it() -> None:
        service = project_room.resources.runs
        key = (project_room.workspace_id, project_id)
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

    assert project_room.client.portal is not None
    project_room.client.portal.call(test_it)


def test_a_transition_announced_while_closing_asks_for_no_publish(
    project_room: RoomHarness,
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

    api = project_room.api
    project_id = project_room.project_id
    started = api.runs.start_run(
        workspace_id=project_room.workspace_id,
        project_id=project_id,
        body=wire.StartRunRequest(graph_id=FLOW_GRAPH_ID, targets=[]),
    )
    assert started.status_code == 201, started.text

    run_started = project_room.runner.started(FIRST).wait(10)

    assert run_started

    async def test_it() -> None:
        service = project_room.resources.runs
        runtime = service._projects.active[(project_room.workspace_id, project_id)]  # pyright: ignore[reportPrivateUsage]  # shutdown is the subject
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

    assert project_room.client.portal is not None
    project_room.client.portal.call(test_it)
