"""An MCP agent's canvas edit, seen from a live Project room (issue #503).

The edit goes in through the real `/mcp` endpoint with a real personal access token, is
applied by the REST route it calls in process, and the room, a browser socket of the
same owner, is told who worked where. The expiry tests use lifetimes of a few tenths of
a second and wait on the frame the timer sends, so what they prove is that the room
clears itself with nobody acting.
"""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from grafy_api.shared.settings import Settings
from grafy_client import wire
from grafy_testkit.api.app import with_setting_values
from grafy_testkit.api.mcp import ACCEPT, call_mcp_tool
from grafy_testkit.api.runs import (
    FLOW_GRAPH_ID,
    Room,
    RoomHarness,
    room_harness,
)

EDIT_SCOPES: tuple[wire.PersonalAccessTokenScope, ...] = (
    "view_project",
    "edit_project",
)


@pytest.fixture
def harness(tmp_path: Path, settings: Settings) -> Iterator[RoomHarness]:
    quick = with_setting_values(
        settings,
        graph_room_agent_focus_seconds=0.5,
        graph_room_agent_presence_seconds=1.0,
    )
    with room_harness(tmp_path, quick, concurrency=4) as live:
        yield live


def _agents(participants: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [item for item in participants if item["source"] == "agent"]


def _leave_of(room: Room, participant_id: str) -> None:
    """Wait for this participant's ``presence.leave``; other tabs leaving are not it."""

    while room.until("presence.leave")["project_room_session_id"] != participant_id:
        pass


def test_an_mcp_edit_shows_the_agent_with_its_focus_in_the_room(
    harness: RoomHarness,
) -> None:
    issued_response = harness.api.workspaces.create_personal_access_token(
        workspace_id=harness.workspace_id,
        body=wire.PersonalAccessTokenCreateRequest(
            label="presence-test",
            scopes=list(EDIT_SCOPES),
            expires_at=datetime.now(UTC) + timedelta(hours=1),
        ),
    )
    assert issued_response.status_code == 201, issued_response.text
    issued = issued_response.data
    token = issued.token
    with harness.open_room(harness.project_id) as owner_room:
        ready = owner_room.expect("room.ready")
        assert _agents(ready["participants"]) == []

        result = call_mcp_tool(
            harness.api,
            token,
            "move_items",
            {
                "project_id": str(harness.project_id),
                "graph_id": FLOW_GRAPH_ID,
                "moves": [{"id": "first", "x": 40.0, "y": 80.0}],
            },
        )
        assert not result.get("isError"), result

        owner_room.until("project.command.accepted")
        join = owner_room.until("presence.join")["participant"]
        update = owner_room.until("presence.update")["participant"]

    assert join["source"] == "agent"
    assert join["project_room_session_id"] == update["project_room_session_id"]
    # Same person as the owner's tab, told apart by source and by its own id.
    assert update["actor"] == ready["actor"]
    assert update["project_room_session_id"] != ready["project_room_session_id"]
    assert update["graph_id"] == FLOW_GRAPH_ID
    assert update["selected_node_ids"] == ["first"]
    assert update["activity"] == "moving_nodes"
    assert update["activity_target_ids"] == ["first"]
    assert update["cursor"] is None
    assert 0 < update["expires_in_seconds"] <= 1.0
    # Nothing in the frame names the credential.
    assert str(issued.id) not in str(update)
    assert token not in str(update)


def test_the_agent_clears_its_focus_and_leaves_on_its_own(
    harness: RoomHarness,
) -> None:
    token_response = harness.api.workspaces.create_personal_access_token(
        workspace_id=harness.workspace_id,
        body=wire.PersonalAccessTokenCreateRequest(
            label="presence-test",
            scopes=list(EDIT_SCOPES),
            expires_at=datetime.now(UTC) + timedelta(hours=1),
        ),
    )
    assert token_response.status_code == 201, token_response.text
    token = token_response.data.token
    with harness.open_room(harness.project_id) as owner_room:
        _ = owner_room.expect("room.ready")

        first_move = call_mcp_tool(
            harness.api,
            token,
            "move_items",
            {
                "project_id": str(harness.project_id),
                "graph_id": FLOW_GRAPH_ID,
                "moves": [{"id": "first", "x": 40.0, "y": 80.0}],
            },
        )

        assert not first_move.get("isError")
        agent_id = owner_room.until("presence.join")["participant"][
            "project_room_session_id"
        ]
        focused = owner_room.until("presence.update")["participant"]
        assert focused["selected_node_ids"] == ["first"]

        cleared = owner_room.until("presence.update")["participant"]
        assert cleared["project_room_session_id"] == agent_id
        assert cleared["selected_node_ids"] == []
        assert cleared["activity"] is None
        assert cleared["graph_id"] == FLOW_GRAPH_ID

        leave = owner_room.until("presence.leave")
        assert leave["project_room_session_id"] == agent_id


def test_a_late_joiner_sees_the_live_agent_and_not_an_expired_one(
    harness: RoomHarness,
) -> None:
    token_response = harness.api.workspaces.create_personal_access_token(
        workspace_id=harness.workspace_id,
        body=wire.PersonalAccessTokenCreateRequest(
            label="presence-test",
            scopes=list(EDIT_SCOPES),
            expires_at=datetime.now(UTC) + timedelta(hours=1),
        ),
    )
    assert token_response.status_code == 201, token_response.text
    token = token_response.data.token
    with harness.open_room(harness.project_id) as owner_room:
        _ = owner_room.expect("room.ready")

        second_move = call_mcp_tool(
            harness.api,
            token,
            "move_items",
            {
                "project_id": str(harness.project_id),
                "graph_id": FLOW_GRAPH_ID,
                "moves": [{"id": "second", "x": 40.0, "y": 80.0}],
            },
        )

        assert not second_move.get("isError")
        agent_id = owner_room.until("presence.join")["participant"][
            "project_room_session_id"
        ]

        with harness.open_room(harness.project_id) as late_room:
            late_ready = late_room.expect("room.ready")
            agents = _agents(late_ready["participants"])
            assert [item["project_room_session_id"] for item in agents] == [agent_id]
            assert agents[0]["selected_node_ids"] == ["second"]

        _leave_of(owner_room, agent_id)
        with harness.open_room(harness.project_id) as after_room:
            ready = after_room.expect("room.ready")

            assert _agents(ready["participants"]) == []


def test_a_token_without_edit_scope_shows_nobody(harness: RoomHarness) -> None:
    reader_response = harness.api.workspaces.create_personal_access_token(
        workspace_id=harness.workspace_id,
        body=wire.PersonalAccessTokenCreateRequest(
            label="presence-test",
            scopes=["view_project"],
            expires_at=datetime.now(UTC) + timedelta(hours=1),
        ),
    )
    assert reader_response.status_code == 201, reader_response.text
    reader = reader_response.data.token
    with harness.open_room(harness.project_id) as owner_room:
        _ = owner_room.expect("room.ready")
        refused = call_mcp_tool(
            harness.api,
            reader,
            "move_items",
            {
                "project_id": str(harness.project_id),
                "graph_id": FLOW_GRAPH_ID,
                "moves": [{"id": "first", "x": 40.0, "y": 80.0}],
            },
        )
        assert refused.get("isError"), refused
        # A read shows nothing either.
        read = call_mcp_tool(
            harness.api,
            reader,
            "get_canvas",
            {"project_id": str(harness.project_id), "graph_id": FLOW_GRAPH_ID},
        )
        assert not read.get("isError"), read

        with harness.open_room(harness.project_id) as probe:
            ready = probe.expect("room.ready")

            assert _agents(ready["participants"]) == []


def test_a_browser_command_by_the_same_owner_is_not_an_agent(
    harness: RoomHarness,
) -> None:
    with harness.open_room(harness.project_id) as owner_room:
        ready = owner_room.expect("room.ready")
        response = harness.api.projects.submit_project_commands(
            workspace_id=harness.workspace_id,
            project_id=harness.project_id,
            body=wire.SubmitProjectCommandRequest.model_validate(
                {
                    "command_id": str(uuid4()),
                    "room_epoch": ready["head"]["room_epoch"],
                    "observed_sequence": ready["head"]["collaboration_sequence"],
                    "commands": [
                        {
                            "kind": "in_graph",
                            "graph_id": FLOW_GRAPH_ID,
                            "command": {
                                "kind": "move_nodes",
                                "positions": [{"node_id": "first", "x": 5.0, "y": 6.0}],
                            },
                        }
                    ],
                }
            ),
        )
        assert response.status_code == 200, response.text
        owner_room.until("project.command.accepted")

        with harness.open_room(harness.project_id) as probe:
            ready = probe.expect("room.ready")

            assert _agents(ready["participants"]) == []


def test_an_agent_is_scoped_to_its_project_and_workspace(
    harness: RoomHarness,
) -> None:
    token_response = harness.api.workspaces.create_personal_access_token(
        workspace_id=harness.workspace_id,
        body=wire.PersonalAccessTokenCreateRequest(
            label="presence-test",
            scopes=list(EDIT_SCOPES),
            expires_at=datetime.now(UTC) + timedelta(hours=1),
        ),
    )
    assert token_response.status_code == 201, token_response.text
    token = token_response.data.token
    foreign = harness.projects["elsewhere"]
    with harness.open_room(
        foreign, workspace_id=harness.foreign_workspace_id
    ) as foreign_room:
        foreign_ready = foreign_room.expect("room.ready")
        with harness.open_room(harness.project_id) as home_room:
            _ = home_room.expect("room.ready")

            moved = call_mcp_tool(
                harness.api,
                token,
                "move_items",
                {
                    "project_id": str(harness.project_id),
                    "graph_id": FLOW_GRAPH_ID,
                    "moves": [{"id": "first", "x": 40.0, "y": 80.0}],
                },
            )

            assert not moved.get("isError")
            home_room.until("presence.join")

        # The token is bound to its own Workspace: the foreign Project is refused, and
        # the foreign room never hears of the agent.
        elsewhere = call_mcp_tool(
            harness.api,
            token,
            "move_items",
            {
                "project_id": str(foreign),
                "graph_id": FLOW_GRAPH_ID,
                "moves": [{"id": "first", "x": 1.0, "y": 1.0}],
            },
        )
        assert elsewhere.get("isError"), elsewhere
        assert _agents(foreign_ready["participants"]) == []
        with harness.open_room(
            foreign, workspace_id=harness.foreign_workspace_id
        ) as probe:
            ready = probe.expect("room.ready")

            assert _agents(ready["participants"]) == []


def test_revoking_the_token_removes_its_agent_at_once(harness: RoomHarness) -> None:
    issued_response = harness.api.workspaces.create_personal_access_token(
        workspace_id=harness.workspace_id,
        body=wire.PersonalAccessTokenCreateRequest(
            label="presence-test",
            scopes=list(EDIT_SCOPES),
            expires_at=datetime.now(UTC) + timedelta(hours=1),
        ),
    )
    assert issued_response.status_code == 201, issued_response.text
    issued = issued_response.data
    token = issued.token
    with harness.open_room(harness.project_id) as owner_room:
        _ = owner_room.expect("room.ready")

        moved = call_mcp_tool(
            harness.api,
            token,
            "move_items",
            {
                "project_id": str(harness.project_id),
                "graph_id": FLOW_GRAPH_ID,
                "moves": [{"id": "first", "x": 40.0, "y": 80.0}],
            },
        )

        assert not moved.get("isError")
        agent_id = owner_room.until("presence.join")["participant"][
            "project_room_session_id"
        ]

        revoked = harness.api.workspaces.revoke_personal_access_token(
            workspace_id=harness.workspace_id, token_id=issued.id
        )
        assert revoked.status_code == 204, revoked.text

        leave = owner_room.until("presence.leave")
        assert leave["project_room_session_id"] == agent_id
        # The revoked token cannot bring it back: the endpoint no longer admits it.
        gone = harness.api.raw.post(
            "/mcp",
            json={"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}},
            headers={"Accept": ACCEPT, "Authorization": f"Bearer {token}"},
        )
        assert gone.status_code == 401
        with harness.open_room(harness.project_id) as probe:
            ready = probe.expect("room.ready")

            assert _agents(ready["participants"]) == []
