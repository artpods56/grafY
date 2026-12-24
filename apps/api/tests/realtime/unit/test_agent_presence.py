"""A personal-access-token client in the room: what it shows, for how long, and to whom.

The hub keeps such an agent in memory with a timer instead of a socket, so these tests
pin the rules that make that safe: it is announced once and then updated, it expires on
its own without anyone else acting, it cannot outgrow its cap, it never crosses a
Project, and a revoked credential or a removed member takes it out at once.

Time is waited on as an event: every expiry test blocks on the frame the timer is about
to send, and the lifetimes are tens of milliseconds only so that wait is short.
"""

import asyncio
from typing import Any
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

from grafy_api.realtime.agent_presence import agent_activity_of
from grafy_api.realtime.hub import ProjectRoomHub
from grafy_api.realtime.pat_presence import (
    MAX_AGENT_PRESENCE_PER_PROJECT,
    AgentActivity,
    agent_session_id,
)
from grafy_api.realtime.protocol import ActorPresentation, PresenceActivityKind
from grafy_api.realtime.sessions import ProjectRoomSession
from grafy_core.domain.collaboration import (
    AddEdgeCommand,
    InGraphCommand,
    MoveNodePosition,
    MoveNodesCommand,
    RemoveEdgesCommand,
    RemoveNodesCommand,
    UpdateNodeConfigurationCommand,
)
from grafy_core.domain.graph_documents import GraphEdge
from starlette.websockets import WebSocketState

WORKSPACE_ID = UUID(int=7)
OWNER_ID = UUID(int=11)
FRAME_WAIT_SECONDS = 5.0


def _browser(project_id: UUID, *, actor_id: UUID = OWNER_ID) -> ProjectRoomSession:
    websocket = AsyncMock()
    websocket.application_state = WebSocketState.CONNECTED
    return ProjectRoomSession(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        project_room_session_id=uuid4(),
        actor_user_id=actor_id,
        credential_reference=f"session:{uuid4()}",
        authorization_version=1,
        actor_presentation=ActorPresentation(
            actor_id=actor_id, display_name="Owner", color="indigo"
        ),
        websocket=websocket,
    )


async def _frame(session: ProjectRoomSession) -> dict[str, Any]:
    message = await asyncio.wait_for(session.outbound.get(), FRAME_WAIT_SECONDS)
    assert message is not None
    return message.model_dump(mode="json")


def _pending(session: ProjectRoomSession) -> list[dict[str, Any]]:
    frames: list[dict[str, Any]] = []
    while not session.outbound.empty():
        message = session.outbound.get_nowait()
        if message is not None:
            frames.append(message.model_dump(mode="json"))
    return frames


async def _act(
    hub: ProjectRoomHub,
    project_id: UUID,
    *,
    token: str = "pat:one",
    user_id: UUID = OWNER_ID,
    activity: AgentActivity | None = None,
) -> Any:
    return await hub.apply_agent_activity(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        actor=ActorPresentation(actor_id=user_id, display_name="Owner", color="indigo"),
        user_id=user_id,
        credential_reference=token,
        activity=activity
        or AgentActivity(
            graph_id="flow",
            node_ids=("first",),
            activity=PresenceActivityKind.EDITING_NODE,
        ),
    )


# --- What an accepted batch says about where the agent worked ----------------------


def test_a_move_focuses_the_moved_nodes() -> None:
    activity = agent_activity_of(
        [
            InGraphCommand(
                graph_id="flow",
                command=MoveNodesCommand(
                    positions=(
                        MoveNodePosition(node_id="a", x=1, y=2),
                        MoveNodePosition(node_id="b", x=3, y=4),
                    )
                ),
            )
        ]
    )
    assert activity == AgentActivity(
        graph_id="flow",
        node_ids=("a", "b"),
        activity=PresenceActivityKind.MOVING_NODES,
    )


def test_a_wire_focuses_both_ends_and_names_the_edge() -> None:
    activity = agent_activity_of(
        [
            InGraphCommand(
                graph_id="flow",
                command=AddEdgeCommand(
                    edge=GraphEdge(
                        id="e1",
                        from_node="a",
                        from_port="value",
                        to_node="b",
                        to_port="items",
                    )
                ),
            )
        ]
    )
    assert activity.node_ids == ("a", "b")
    assert activity.edge_ids == ("e1",)
    assert activity.activity is PresenceActivityKind.CONNECTING


def test_a_node_the_batch_removed_is_not_where_the_agent_is() -> None:
    activity = agent_activity_of(
        [
            InGraphCommand(
                graph_id="flow",
                command=UpdateNodeConfigurationCommand(
                    node_id="a", field="value", value=1
                ),
            ),
            InGraphCommand(
                graph_id="flow",
                command=UpdateNodeConfigurationCommand(
                    node_id="b", field="value", value=1
                ),
            ),
            InGraphCommand(
                graph_id="flow", command=RemoveNodesCommand(node_ids=("a",))
            ),
        ]
    )
    assert activity.node_ids == ("b",)
    assert activity.activity is PresenceActivityKind.EDITING_NODE


def test_a_wire_the_batch_removed_is_not_left_selected() -> None:
    activity = agent_activity_of(
        [
            InGraphCommand(
                graph_id="flow",
                command=AddEdgeCommand(
                    edge=GraphEdge(
                        id="e1",
                        from_node="a",
                        from_port="value",
                        to_node="b",
                        to_port="items",
                    )
                ),
            ),
            InGraphCommand(
                graph_id="flow", command=RemoveEdgesCommand(edge_ids=("e1",))
            ),
        ]
    )
    assert activity.edge_ids == ()
    assert activity.node_ids == ("a", "b")
    assert activity.activity is None


def test_removing_a_node_takes_its_wires_and_the_connecting_activity_with_it() -> None:
    activity = agent_activity_of(
        [
            InGraphCommand(
                graph_id="flow",
                command=AddEdgeCommand(
                    edge=GraphEdge(
                        id="e1",
                        from_node="a",
                        from_port="value",
                        to_node="b",
                        to_port="items",
                    )
                ),
            ),
            InGraphCommand(
                graph_id="flow",
                command=AddEdgeCommand(
                    edge=GraphEdge(
                        id="e2",
                        from_node="b",
                        from_port="value",
                        to_node="c",
                        to_port="items",
                    )
                ),
            ),
            InGraphCommand(
                graph_id="flow", command=RemoveNodesCommand(node_ids=("a",))
            ),
        ]
    )
    assert activity.node_ids == ("b", "c")
    assert activity.edge_ids == ("e2",)
    assert activity.activity is PresenceActivityKind.CONNECTING

    activity = agent_activity_of(
        [
            InGraphCommand(
                graph_id="flow",
                command=AddEdgeCommand(
                    edge=GraphEdge(
                        id="e1",
                        from_node="a",
                        from_port="value",
                        to_node="b",
                        to_port="items",
                    )
                ),
            ),
            InGraphCommand(
                graph_id="flow", command=RemoveNodesCommand(node_ids=("a", "b"))
            ),
        ]
    )
    assert activity == AgentActivity(graph_id="flow")


def test_a_batch_that_only_removes_shows_the_graph_and_no_focus() -> None:
    activity = agent_activity_of(
        [InGraphCommand(graph_id="flow", command=RemoveNodesCommand(node_ids=("a",)))]
    )
    assert activity == AgentActivity(graph_id="flow")


def test_the_last_graph_of_a_batch_is_the_one_it_worked_in() -> None:
    activity = agent_activity_of(
        [
            InGraphCommand(
                graph_id="one",
                command=UpdateNodeConfigurationCommand(node_id="a", field="v", value=1),
            ),
            InGraphCommand(
                graph_id="two",
                command=UpdateNodeConfigurationCommand(node_id="z", field="v", value=1),
            ),
        ]
    )
    assert activity.graph_id == "two"
    assert activity.node_ids == ("z",)


def test_focus_is_bounded_like_browser_presence() -> None:
    positions = tuple(MoveNodePosition(node_id=f"n{i}", x=0, y=0) for i in range(200))
    activity = agent_activity_of(
        [InGraphCommand(graph_id="flow", command=MoveNodesCommand(positions=positions))]
    )
    assert len(activity.node_ids) == 64


# --- The agent in the room ---------------------------------------------------------


def test_an_agent_is_announced_once_then_updated_and_is_not_the_owners_browser() -> (
    None
):
    async def exercise() -> None:
        hub = ProjectRoomHub()
        project_id = uuid4()
        owner_tab = _browser(project_id)
        await hub.join(owner_tab)
        await hub.register_presence(owner_tab)

        first = await _act(hub, project_id)
        second = await _act(
            hub,
            project_id,
            activity=AgentActivity(
                graph_id="flow",
                node_ids=("second",),
                activity=PresenceActivityKind.MOVING_NODES,
            ),
        )

        frames = _pending(owner_tab)
        assert [frame["type"] for frame in frames] == [
            "presence.join",
            "presence.update",
            "presence.update",
        ]
        join = frames[0]["participant"]
        assert join["source"] == "agent"
        assert join["selected_node_ids"] == []
        assert join["presence_sequence"] == 0
        assert [frame["participant"]["presence_sequence"] for frame in frames[1:]] == [
            1,
            2,
        ]
        assert frames[2]["participant"]["selected_node_ids"] == ["second"]
        assert frames[2]["participant"]["activity_target_ids"] == ["second"]
        # The same owner, a different participant: the avatar must not merge with the tab.
        assert first.actor == owner_tab.actor_presentation
        assert second.project_room_session_id == first.project_room_session_id
        assert first.project_room_session_id != owner_tab.project_room_session_id
        assert first.project_room_session_id == agent_session_id(project_id, "pat:one")
        assert "pat:one" not in str(frames)

        participants = await hub.participants_for(
            workspace_id=WORKSPACE_ID, project_id=project_id
        )
        assert sorted(item.source for item in participants) == ["agent", "browser"]
        await hub.shutdown()

    asyncio.run(exercise())


def test_two_tokens_of_one_owner_are_two_agents() -> None:
    async def exercise() -> None:
        hub = ProjectRoomHub()
        project_id = uuid4()
        first = await _act(hub, project_id, token="pat:one")
        second = await _act(hub, project_id, token="pat:two")
        assert first.project_room_session_id != second.project_room_session_id
        await hub.shutdown()

    asyncio.run(exercise())


def test_focus_clears_then_the_agent_leaves_without_anyone_else_acting() -> None:
    async def exercise() -> None:
        hub = ProjectRoomHub(agent_focus_seconds=0.03, agent_presence_seconds=0.12)
        project_id = uuid4()
        watcher = _browser(project_id, actor_id=UUID(int=12))
        await hub.join(watcher)
        agent = await _act(hub, project_id)
        session_id = str(agent.project_room_session_id)
        assert agent.expires_in_seconds == 0.12

        assert (await _frame(watcher))["type"] == "presence.join"
        assert (await _frame(watcher))["participant"]["selected_node_ids"] == ["first"]
        cleared = await _frame(watcher)
        assert cleared["type"] == "presence.update"
        assert cleared["participant"]["selected_node_ids"] == []
        assert cleared["participant"]["activity"] is None
        assert cleared["participant"]["graph_id"] == "flow"
        assert cleared["participant"]["presence_sequence"] == 2
        leave = await _frame(watcher)
        assert leave == {
            "protocol_version": 2,
            "type": "presence.leave",
            "project_room_session_id": session_id,
        }
        assert (
            await hub.participants_for(workspace_id=WORKSPACE_ID, project_id=project_id)
            == []
        )
        await hub.shutdown()

    asyncio.run(exercise())


def test_a_new_edit_restarts_the_lifetime() -> None:
    async def exercise() -> None:
        hub = ProjectRoomHub(agent_focus_seconds=0.15, agent_presence_seconds=0.4)
        project_id = uuid4()
        watcher = _browser(project_id, actor_id=UUID(int=12))
        await hub.join(watcher)
        await _act(hub, project_id)
        assert (await _frame(watcher))["type"] == "presence.join"
        assert (await _frame(watcher))["participant"]["presence_sequence"] == 1
        # The first focus is about to clear; an edit now replaces it with a fresh one.
        await _act(hub, project_id)
        refreshed = await _frame(watcher)
        assert refreshed["participant"]["presence_sequence"] == 2
        assert refreshed["participant"]["selected_node_ids"] == ["first"]
        cleared = await _frame(watcher)
        assert cleared["participant"]["presence_sequence"] == 3
        assert cleared["participant"]["selected_node_ids"] == []
        assert (await _frame(watcher))["type"] == "presence.leave"
        await hub.shutdown()

    asyncio.run(exercise())


def test_an_agent_never_reaches_another_project() -> None:
    async def exercise() -> None:
        hub = ProjectRoomHub()
        here, elsewhere = uuid4(), uuid4()
        neighbour = _browser(elsewhere)
        await hub.join(neighbour)
        await _act(hub, here)
        assert _pending(neighbour) == []
        assert (
            await hub.participants_for(workspace_id=WORKSPACE_ID, project_id=elsewhere)
            == []
        )
        assert agent_session_id(here, "pat:one") != agent_session_id(
            elsewhere, "pat:one"
        )
        await hub.shutdown()

    asyncio.run(exercise())


def test_agents_per_project_are_capped_and_the_idlest_goes_first() -> None:
    async def exercise() -> None:
        hub = ProjectRoomHub()
        project_id = uuid4()
        watcher = _browser(project_id, actor_id=UUID(int=12))
        await hub.join(watcher)
        for index in range(MAX_AGENT_PRESENCE_PER_PROJECT):
            await _act(hub, project_id, token=f"pat:{index}")
        _ = _pending(watcher)

        await _act(hub, project_id, token="pat:overflow")

        frames = _pending(watcher)
        assert [frame["type"] for frame in frames[:1]] == ["presence.leave"]
        assert frames[0]["project_room_session_id"] == str(
            agent_session_id(project_id, "pat:0")
        )
        participants = await hub.participants_for(
            workspace_id=WORKSPACE_ID, project_id=project_id
        )
        assert len(participants) == MAX_AGENT_PRESENCE_PER_PROJECT
        await hub.shutdown()

    asyncio.run(exercise())


def test_a_revoked_token_takes_only_its_own_agent_out() -> None:
    async def exercise() -> None:
        hub = ProjectRoomHub()
        project_id = uuid4()
        watcher = _browser(project_id, actor_id=UUID(int=12))
        await hub.join(watcher)
        revoked = await _act(hub, project_id, token="pat:revoked")
        kept = await _act(hub, project_id, token="pat:kept")
        _ = _pending(watcher)

        await hub.drop_agent_presence(
            workspace_id=WORKSPACE_ID, credential_reference="pat:revoked"
        )

        frames = _pending(watcher)
        assert [frame["type"] for frame in frames] == ["presence.leave"]
        assert frames[0]["project_room_session_id"] == str(
            revoked.project_room_session_id
        )
        remaining = await hub.participants_for(
            workspace_id=WORKSPACE_ID, project_id=project_id
        )
        assert [item.project_room_session_id for item in remaining] == [
            kept.project_room_session_id
        ]
        await hub.shutdown()

    asyncio.run(exercise())


def test_a_member_who_lost_access_loses_their_agents_in_that_workspace_only() -> None:
    async def exercise() -> None:
        hub = ProjectRoomHub()
        project_id = uuid4()
        gone, stays = UUID(int=21), UUID(int=22)
        await _act(hub, project_id, token="pat:gone", user_id=gone)
        await _act(hub, project_id, token="pat:stays", user_id=stays)

        await hub.close_workspace_user(
            workspace_id=WORKSPACE_ID, user_id=gone, code=4004, reason="access_revoked"
        )

        remaining = await hub.participants_for(
            workspace_id=WORKSPACE_ID, project_id=project_id
        )
        assert [item.actor.actor_id for item in remaining] == [stays]
        await hub.shutdown()

    asyncio.run(exercise())


def test_closing_a_project_forgets_its_agents() -> None:
    async def exercise() -> None:
        hub = ProjectRoomHub()
        project_id = uuid4()
        await _act(hub, project_id)
        await hub.close_project(workspace_id=WORKSPACE_ID, project_id=project_id)
        assert (
            await hub.participants_for(workspace_id=WORKSPACE_ID, project_id=project_id)
            == []
        )
        await hub.shutdown()

    asyncio.run(exercise())
