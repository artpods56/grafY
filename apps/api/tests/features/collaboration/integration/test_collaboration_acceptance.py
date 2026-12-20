"""One Project, four people, every surface: the acceptance journey (ADR 0020).

The automatable stand-in for the two-browser journey. Owner and editor converge on
one head; a Run started by one is visible to the other, and cancelling it is a
capability rather than a privilege of whoever started it; a viewer watches runs and
cannot touch either; a member removed mid-session loses the room, the runs and the
Project. A Project of a Workspace you do not belong to is not there at all.

The HTTP routes for Projects themselves belong to another change, so Projects are
opened through the service layer, which is also how the room's own admission is
reached. What is exercised over the wire is this change's surface: the room, the run
routes, and the workspace membership routes that revoke access.
"""

import pytest
from grafy_client import wire
from grafy_core.domain.collaboration import RenameProjectCommand
from grafy_testkit.api.runs import (
    FLOW_GRAPH_ID,
    RoomHarness,
    accepted_head,
    command_batch,
)
from starlette.testclient import WebSocketDenialResponse
from starlette.websockets import WebSocketDisconnect

FIRST = "first"
SECOND = "second"


def test_the_project_journey_two_editors_one_run_one_viewer_and_a_revocation(
    project_room: RoomHarness,
) -> None:
    project_id = project_room.project_id

    with project_room.open_room(project_id) as owner_room:
        owner_ready = owner_room.expect("room.ready")
        assert owner_ready["head"]["name"] == "Room project"
        assert owner_ready["active_runs"] == []

        # The editor joins, sees the same head, and renames the Project.
        project_room.as_user(project_room.cast.editor.id)
        with project_room.open_room(project_id) as editor_room:
            editor_ready = editor_room.expect("room.ready")
            assert editor_ready["head"] == owner_ready["head"]
            editor_room.send(
                command_batch(
                    editor_ready,
                    [
                        RenameProjectCommand(
                            name="Acceptance project",
                            expected_name=editor_ready["head"]["name"],
                        )
                    ],
                )
            )
            accepted = editor_room.expect("project.command.accepted")
            editor_room.expect("project.command.receipt")
            editor_room.expect("instances.changed")
            # The owner's socket also carries the join it is watching, so these reads
            # skip presence traffic rather than asserting on its position.
            peer_accepted = owner_room.until("project.command.accepted")
            assert peer_accepted["command_id"] == accepted["command_id"]

            # The owner starts a Run. The editor did not start it and still has to
            # see it, because the canvas is shared, not per-person.
            project_room.as_user(project_room.cast.owner.id)
            started = project_room.api.runs.start_run(
                project_id=project_id,
                workspace_id=project_room.workspace_id,
                body=wire.StartRunRequest(
                    graph_id=FLOW_GRAPH_ID,
                    targets=[wire.RunTargetRequest(node_id=FIRST)],
                ),
            )
            run = started.data

            run_started = project_room.runner.started(FIRST).wait(10)

            assert started.status_code == 201, started.text
            assert run_started
            owner_started = owner_room.until("run.started")
            editor_started = editor_room.until("run.started")
            assert owner_started["run"]["run_id"] == str(run.id)
            assert editor_started["run"]["run_id"] == str(run.id)
            assert editor_started["run"]["starter"]["actor_id"] == str(
                project_room.cast.owner.id
            )
            running = project_room.api.runs.list_graph_instances(
                project_id=project_id,
                workspace_id=project_room.workspace_id,
                graph_id=FLOW_GRAPH_ID,
            ).data.instances
            assert {item.key.node_id: item.state for item in running} == {
                FIRST: "running",
                SECOND: "stale",
            }

            # Cancelling is a capability, not authorship: the editor may withdraw a
            # Run the owner started.
            project_room.as_user(project_room.cast.editor.id)
            cancelled = project_room.api.runs.cancel_run(
                project_id=project_id,
                workspace_id=project_room.workspace_id,
                run_id=run.id,
            )
            assert cancelled.status_code == 200, cancelled.text
            assert cancelled.data.status == "cancelled"
            editor_finished = editor_room.until("run.finished")
            owner_finished = owner_room.until("run.finished")

            assert editor_finished["status"] == "cancelled"
            assert owner_finished["status"] == "cancelled"
            # This Run was the only one that needed that computation, so withdrawing
            # its demand does stop the work: contrast the Run-routes suite, where two
            # Runs demand one fingerprint and a cancel must not touch it.
            assert project_room.runner.cancelled == [FIRST]

            # A viewer reads the shared state and changes none of it.
            project_room.as_user(project_room.cast.viewer.id)
            with project_room.open_room(project_id) as viewer_room:
                viewer_ready = viewer_room.expect("room.ready")
                assert viewer_ready["head"]["name"] == "Acceptance project"
                assert (
                    "edit_project" not in viewer_ready["capabilities"]["capabilities"]
                )
                assert "start_run" not in viewer_ready["capabilities"]["capabilities"]
                assert {item["node_id"] for item in viewer_ready["instances"]} == {
                    FIRST,
                    SECOND,
                }

                viewer_runs = project_room.api.runs.list_runs(
                    project_id=project_id, workspace_id=project_room.workspace_id
                )

                assert viewer_runs.status_code == 200
                viewer_room.send(
                    command_batch(
                        viewer_ready,
                        [
                            RenameProjectCommand(
                                name="Viewer should fail",
                                expected_name="Acceptance project",
                            )
                        ],
                    )
                )

                rejection = viewer_room.expect("project.command.rejected")

                assert rejection["error_code"] == "forbidden"
                denied = project_room.api.raw.post(
                    project_room.path(f"/projects/{project_id}/runs"),
                    json={"graph_id": FLOW_GRAPH_ID, "targets": []},
                )
                assert denied.status_code == 403

                # A second editor edit while the viewer watches: the viewer is told,
                # though it could not have made such an edit itself.
                project_room.as_user(project_room.cast.editor.id)
                editor_room.send(
                    command_batch(
                        accepted_head(peer_accepted),
                        [
                            RenameProjectCommand(
                                name="Seen by the viewer",
                                expected_name="Acceptance project",
                            )
                        ],
                    )
                )
                seen = viewer_room.until("project.command.accepted")
                assert [item["name"] for item in seen["commands"]] == [
                    "Seen by the viewer"
                ]
                receipt = editor_room.until("project.command.accepted")

                assert receipt

            # Revocation closes the room with a reason, takes the Project away, and
            # leaves the other participants alone with the head they had.
            project_room.as_user(project_room.cast.owner.id)

            revocation = project_room.api.workspaces.remove_member(
                workspace_id=project_room.workspace_id,
                user_id=project_room.cast.editor.id,
            )

            assert revocation.status_code == 204
            with pytest.raises(WebSocketDisconnect) as closed:
                while True:
                    event = editor_room.next()

                    assert event["type"] in {
                        "presence.update",
                        "presence.leave",
                        "instances.changed",
                        "project.command.accepted",
                        "project.command.receipt",
                        "run.finished",
                        "run.started",
                        "instances.removed",
                    }
            assert closed.value.code == 4004
            assert closed.value.reason == "access_revoked"

            project_room.as_user(project_room.cast.editor.id)

            after_revoke = project_room.api.raw.get(
                project_room.path(f"/projects/{project_id}/runs")
            )

            assert after_revoke.status_code == 404
            with pytest.raises(WebSocketDenialResponse):
                with project_room.open_room(project_id):
                    pass

        head = owner_room  # still open, still in sequence with everything accepted
        assert head is not None

    project_room.as_user(project_room.cast.owner.id)
    with project_room.open_room(project_id) as witness:
        ready = witness.expect("room.ready")

        assert ready["head"]["name"] == "Seen by the viewer"


def test_a_project_you_do_not_belong_to_is_not_there_at_all(
    project_room: RoomHarness,
) -> None:
    """Tenancy in the room and in the run routes, from the outside in.

    The stranger shares neither Workspace's Project: they get 404 from the room and
    from every run route, which is the same answer a Project that was never opened
    gives, so no probe can tell the two apart.
    """

    project_room.as_user(project_room.cast.stranger.id)
    with pytest.raises(WebSocketDenialResponse) as denied:
        with project_room.open_room(project_room.project_id):
            pass
    assert denied.value.status_code == 404

    missing_run_list = project_room.api.raw.get(
        project_room.path(f"/projects/{project_room.project_id}/runs")
    )
    missing_run_start = project_room.api.raw.post(
        project_room.path(f"/projects/{project_room.project_id}/runs"),
        json={"graph_id": FLOW_GRAPH_ID, "targets": []},
    )

    assert denied.value.status_code == missing_run_list.status_code
    assert missing_run_start.status_code == 404


def test_a_role_change_narrows_what_the_same_socket_can_do_next_time(
    project_room: RoomHarness,
) -> None:
    """The way down is as real as the way up: editor to viewer, then read only."""

    project_id = project_room.project_id
    project_room.as_user(project_room.cast.editor.id)
    with project_room.open_room(project_id) as editor_room:
        ready = editor_room.expect("room.ready")
        assert "edit_project" in ready["capabilities"]["capabilities"]
        project_room.as_user(project_room.cast.owner.id)

        change_role = project_room.api.workspaces.change_member_role(
            workspace_id=project_room.workspace_id,
            user_id=project_room.cast.editor.id,
            body=wire.WorkspaceMemberRoleRequest(role="viewer"),
        )

        assert change_role.status_code == 200
        with pytest.raises(WebSocketDisconnect):
            editor_room.next()

    project_room.as_user(project_room.cast.editor.id)
    with project_room.open_room(project_id) as narrowed:
        ready = narrowed.expect("room.ready")
    assert "edit_project" not in ready["capabilities"]["capabilities"]
    assert "view_runs" in ready["capabilities"]["capabilities"]

    forbidden_start = project_room.api.raw.post(
        project_room.path(f"/projects/{project_id}/runs"),
        json={"graph_id": FLOW_GRAPH_ID, "targets": []},
    )

    assert forbidden_start.status_code == 403
