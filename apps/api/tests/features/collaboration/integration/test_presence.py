"""Project room presence, membership changes, heartbeats and protocol errors."""

import json
from collections.abc import Iterator
from pathlib import Path

import pytest
from grafy_api.realtime.protocol import RoomHeartbeatMessage
from grafy_api.shared.settings import Settings
from grafy_client import wire
from grafy_core.domain.identity import WorkspaceRole
from grafy_testkit.api.runs import (
    FLOW_GRAPH_ID,
    RoomHarness,
    room_harness,
)
from starlette.websockets import WebSocketDisconnect

from apps.api.tests.features.collaboration.integration.room_support import rename


@pytest.fixture
def heartbeat_harness(tmp_path: Path, settings: Settings) -> Iterator[RoomHarness]:
    with room_harness(
        tmp_path, settings, heartbeat_seconds=0.05, concurrency=4
    ) as live:
        yield live


def test_a_role_change_closes_the_room_with_permissions_changed(
    project_room: RoomHarness,
) -> None:
    project_id = project_room.project_id
    project_room.as_user(project_room.cast.editor.id)

    with project_room.open_room(project_id) as editor_room:
        editor_room.expect("room.ready")
        project_room.as_user(project_room.cast.owner.id)
        change_role_response = project_room.api.workspaces.change_member_role(
            workspace_id=project_room.workspace_id,
            user_id=project_room.cast.editor.id,
            body=wire.WorkspaceMemberRoleRequest.model_validate(
                {"role": WorkspaceRole.VIEWER.value}
            ),
        )
        assert change_role_response.status_code == 200, change_role_response.text

        with pytest.raises(WebSocketDisconnect) as closed:
            editor_room.next()
        assert closed.value.code == 4003
        assert closed.value.reason == "permissions_changed"

    project_room.as_user(project_room.cast.editor.id)
    with project_room.open_room(project_id) as viewer_room:
        ready = viewer_room.expect("room.ready")
    assert "edit_project" not in ready["capabilities"]["capabilities"]
    assert "view_project" in ready["capabilities"]["capabilities"]
    assert ready["capabilities"]["authorization_version"] >= 2


def test_a_heartbeat_revalidates_membership_when_invalidation_was_lost(
    heartbeat_harness: RoomHarness,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The heartbeat is the backstop for a post-commit room close that never came."""

    async def _skip_room_close(*_args: object, **_kwargs: object) -> None:
        return None

    monkeypatch.setattr(
        "grafy_api.features.workspaces.router.close_user_rooms_for_permission_change",
        _skip_room_close,
    )
    harness = heartbeat_harness
    project_id = harness.project_id
    harness.as_user(harness.cast.editor.id)

    with harness.connect_room(project_id) as session:
        frame = session.receive_json()

        assert frame["type"] == "room.ready"
        harness.as_user(harness.cast.owner.id)
        change_role_response = harness.api.workspaces.change_member_role(
            workspace_id=harness.workspace_id,
            user_id=harness.cast.editor.id,
            body=wire.WorkspaceMemberRoleRequest.model_validate(
                {"role": WorkspaceRole.VIEWER.value}
            ),
        )
        assert change_role_response.status_code == 200, change_role_response.text

        message = session.receive()
        while message["type"] == "websocket.send":
            # A heartbeat queued before the role commit may still arrive first.
            assert json.loads(message["text"])["type"] == "room.heartbeat"
            message = session.receive()
    assert message["type"] == "websocket.close"
    assert message["code"] == 4003
    assert message["reason"] == "permissions_changed"


def test_the_room_keeps_its_own_heartbeat_on_the_wire(
    heartbeat_harness: RoomHarness,
) -> None:
    harness = heartbeat_harness
    with harness.connect_room(harness.project_id) as session:
        ready = session.receive_json()
        heartbeat = session.receive_json()

    assert ready["type"] == "room.ready"
    assert heartbeat["type"] == "room.heartbeat"
    assert heartbeat["protocol_version"] == 1
    assert (
        heartbeat["authorization_version"]
        == ready["capabilities"]["authorization_version"]
    )
    RoomHeartbeatMessage.model_validate(heartbeat)


def test_presence_clears_when_access_is_revoked(project_room: RoomHarness) -> None:
    project_id = project_room.project_id

    with project_room.open_room(project_id) as owner_room:
        owner_room.expect("room.ready")
        project_room.as_user(project_room.cast.editor.id)
        with project_room.open_room(project_id) as editor_room:
            editor_ready = editor_room.expect("room.ready")
            owner_room.until("presence.join")

            project_room.as_user(project_room.cast.owner.id)
            removed = project_room.api.workspaces.remove_member(
                workspace_id=project_room.workspace_id,
                user_id=project_room.cast.editor.id,
            )
            assert removed.status_code == 204

            with pytest.raises(WebSocketDisconnect) as closed:
                while True:
                    event = editor_room.next()

                    assert event["type"] in {
                        "presence.update",
                        "room.heartbeat",
                    }
            assert closed.value.code == 4004
            assert closed.value.reason == "access_revoked"

            leave = owner_room.until("presence.leave")
            assert (
                leave["project_room_session_id"]
                == editor_ready["project_room_session_id"]
            )


def test_presence_reaches_the_other_participant_and_the_next_joiner(
    project_room: RoomHarness,
) -> None:
    project_id = project_room.project_id

    with project_room.open_room(project_id) as owner_room:
        owner_ready = owner_room.expect("room.ready")
        assert len(owner_ready["participants"]) == 1

        project_room.as_user(project_room.cast.editor.id)
        with project_room.open_room(project_id) as editor_room:
            editor_ready = editor_room.expect("room.ready")
            assert {
                item["project_room_session_id"] for item in editor_ready["participants"]
            } == {
                owner_ready["project_room_session_id"],
                editor_ready["project_room_session_id"],
            }

            join = owner_room.until("presence.join")
            assert (
                join["participant"]["project_room_session_id"]
                == editor_ready["project_room_session_id"]
            )
            assert join["participant"]["actor"]["actor_id"] == str(
                project_room.cast.editor.id
            )
            # A join says who is here, not where they are: the Graph and the cursor
            # arrive with the first update.
            assert join["participant"]["graph_id"] is None
            assert join["participant"]["cursor"] is None

            editor_room.send(
                {
                    "protocol_version": 1,
                    "type": "presence.update",
                    "graph_id": FLOW_GRAPH_ID,
                    "presence_sequence": 1,
                    "cursor": {"x": 12.5, "y": -4.0},
                    "selected_node_ids": ["first"],
                    "selected_edge_ids": [],
                    "activity": "moving_nodes",
                    "activity_target_ids": ["first"],
                    "transient_node_positions": [
                        {"node_id": "first", "x": 3.0, "y": 4.0}
                    ],
                }
            )
            update = owner_room.until("presence.update")
            assert update["participant"]["presence_sequence"] == 1
            assert update["participant"]["cursor"] == {"x": 12.5, "y": -4.0}
            assert update["participant"]["selected_node_ids"] == ["first"]
            assert update["participant"]["activity"] == "moving_nodes"
            assert update["participant"]["transient_node_positions"] == [
                {"node_id": "first", "x": 3.0, "y": 4.0}
            ]

        leave = owner_room.until("presence.leave")
        assert (
            leave["project_room_session_id"] == editor_ready["project_room_session_id"]
        )


def test_a_frame_that_is_not_a_room_message_closes_the_room_with_protocol_error(
    project_room: RoomHarness,
) -> None:
    """One bad frame ends the connection, not the Project.

    The client that sent it reconnects; the participants it shares the room with keep
    their sequence, their head and their Runs.
    """

    project_id = project_room.project_id
    with project_room.open_room(project_id) as owner_room:
        owner_ready = owner_room.expect("room.ready")
        project_room.as_user(project_room.cast.viewer.id)
        with project_room.open_room(project_id) as viewer_room:
            viewer_room.expect("room.ready")
            viewer_room.send({"protocol_version": 1, "type": "graph.command.submit"})
            with pytest.raises(WebSocketDisconnect) as closed:
                viewer_room.next()

            assert closed.value.code == 4008
            assert closed.value.reason == "protocol_error"

            # The participant it shared the room with is untouched by it: same head,
            # next batch accepted one after it.
            owner_room.send(rename(owner_ready, "Unbothered"))
            accepted = owner_room.until("project.command.accepted")
            assert accepted["sequence"] == (
                owner_ready["head"]["collaboration_sequence"] + 1
            )
