"""Participants share Run events and see the same stale instances after an edit."""

from typing import Any
from uuid import UUID

from grafy_client import wire
from grafy_core.domain.collaboration import (
    InGraphCommand,
    UpdateNodeConfigurationCommand,
)
from grafy_testkit.api.runs import (
    FLOW_GRAPH_ID,
    Room,
    RoomHarness,
    command_batch,
)

from apps.api.tests.features.collaboration.integration.room_support import FIRST, SECOND


def test_both_participants_see_both_runs_start_and_finish(
    project_room: RoomHarness,
) -> None:
    """Two Runs, one Project, two participants: neither view is private.

    The Project does not narrow to one execution: two demands are active at once and
    every participant derives the same canvas from the same frames.
    """

    project_id = project_room.project_id

    with project_room.open_room(project_id) as owner_room:
        owner_ready = owner_room.expect("room.ready")
        assert owner_ready["active_runs"] == []
        project_room.as_user(project_room.cast.editor.id)
        with project_room.open_room(project_id) as editor_room:
            editor_ready = editor_room.expect("room.ready")
            assert editor_ready["active_runs"] == []

            project_room.as_user(project_room.cast.owner.id)
            first = project_room.api.runs.start_run(
                workspace_id=project_room.workspace_id,
                project_id=project_id,
                body=wire.StartRunRequest(
                    graph_id=FLOW_GRAPH_ID,
                    targets=[wire.RunTargetRequest(node_id=FIRST)],
                ),
            ).data
            second = project_room.api.runs.start_run(
                workspace_id=project_room.workspace_id,
                project_id=project_id,
                body=wire.StartRunRequest(
                    graph_id=FLOW_GRAPH_ID,
                    targets=[wire.RunTargetRequest(node_id=SECOND)],
                ),
            ).data

            first_started = project_room.runner.started(FIRST).wait(10)
            second_started = project_room.runner.started(SECOND).wait(10)

            assert first_started
            assert second_started

            running_ids = active_ids(project_room, project_id)

            assert sorted(running_ids) == sorted([str(first.id), str(second.id)])
            for room in (owner_room, editor_room):
                started = {room.until("run.started")["run"]["run_id"] for _ in range(2)}
                assert started == {str(first.id), str(second.id)}

            # A third participant joining now learns about both from the ready frame.
            project_room.as_user(project_room.cast.viewer.id)
            with project_room.open_room(project_id) as viewer_room:
                ready = viewer_room.expect("room.ready")
                assert {item["run_id"] for item in ready["active_runs"]} == {
                    str(first.id),
                    str(second.id),
                }
                assert {
                    item["starter"]["actor_id"] for item in ready["active_runs"]
                } == {str(project_room.cast.owner.id)}
                # ... and still sees the instance states of every Graph it loaded.
                assert {item["node_id"] for item in ready["instances"]} == {
                    FIRST,
                    SECOND,
                }
                assert {item["state"] for item in ready["instances"]} == {"running"}

            project_room.runner.release(FIRST, SECOND)
            for room in (owner_room, editor_room):
                statuses: dict[str, str] = {}
                while len(statuses) < 2:
                    message = room.next()
                    if message["type"] == "run.finished":
                        statuses[message["run_id"]] = message["status"]
                assert statuses == {
                    str(first.id): "succeeded",
                    str(second.id): "succeeded",
                }


def test_an_edit_while_a_run_is_gated_leaves_the_instance_stale_for_everyone(
    project_room: RoomHarness,
) -> None:
    """Edits never lock the document, and the edit is what makes the result stale.

    The computation stores what it produced under the fingerprint it started with; the
    instance the edit moved reads stale from the moment the batch is accepted, and
    stays stale after that result lands, because the document asks for a different
    fingerprint now.
    """

    project_id = project_room.project_id
    started = project_room.api.runs.start_run(
        workspace_id=project_room.workspace_id,
        project_id=project_id,
        body=wire.StartRunRequest(
            graph_id=FLOW_GRAPH_ID, targets=[wire.RunTargetRequest(node_id=FIRST)]
        ),
    ).data

    run_started = project_room.runner.started(FIRST).wait(10)

    assert run_started

    with project_room.open_room(project_id) as room:
        # This Run started before the join, so the participant learns of it from the
        # ready frame: there is no live run.started for news it missed.
        ready = room.expect("room.ready")
        assert [item["run_id"] for item in ready["active_runs"]] == [str(started.id)]
        running = {item["node_id"]: item for item in ready["instances"]}
        assert running[FIRST]["state"] == "running"

        room.send(
            command_batch(
                ready,
                [
                    InGraphCommand(
                        graph_id=FLOW_GRAPH_ID,
                        command=UpdateNodeConfigurationCommand(
                            node_id=FIRST,
                            field="value",
                            value=2,
                            expected_value=1,
                        ),
                    )
                ],
            )
        )
        room.until("project.command.accepted")
        # A live Run makes its own claims about these instances, so the room can
        # report the run's view of them around the edit's delta. What the participant
        # must never miss is the moved instance going stale, under a new fingerprint.
        moved = _stale_delta_for(room, FIRST)
        assert moved["fingerprint"] != running[FIRST]["fingerprint"]

        project_room.runner.release(FIRST)
        finished = room.until("run.finished")
        assert finished["run_id"] == str(started.id)
        assert finished["status"] == "succeeded"

    after = _instances(project_room, project_id)
    assert after[FIRST].state == "stale"
    assert after[FIRST].last_result_fingerprint is not None
    assert after[FIRST].fingerprint == moved["fingerprint"]


def active_ids(harness: RoomHarness, project_id: UUID) -> list[str]:
    response = harness.api.runs.list_runs(
        project_id=project_id, workspace_id=harness.workspace_id, active=True
    )
    assert response.status_code == 200, response.text
    return [str(item.id) for item in response.data.runs]


def _instances(
    harness: RoomHarness, project_id: UUID
) -> dict[str, wire.InstanceStateResponse]:
    response = harness.api.runs.list_graph_instances(
        project_id=project_id, workspace_id=harness.workspace_id, graph_id=FLOW_GRAPH_ID
    )
    assert response.status_code == 200, response.text
    return {item.key.node_id: item for item in response.data.instances}


def _stale_delta_for(room: Room, node_id: str, *, limit: int = 8) -> dict[str, Any]:
    """The next instance delta that reports `node_id` stale."""

    for _ in range(limit):
        frame = room.next()
        if frame["type"] != "instances.changed":
            continue
        for item in frame["changed"]:
            if item["node_id"] == node_id and item["state"] == "stale":
                return item
    raise AssertionError(f"no delta reported {node_id} stale within {limit} frames")
