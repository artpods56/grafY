"""Presence ordering, slow consumers, FIFO delivery and room closure."""

import asyncio
from typing import Any
from uuid import UUID, uuid4

from grafy_api.realtime.hub import ProjectRoomHub
from grafy_api.realtime.protocol import (
    PresencePoint,
    PresenceUpdateSubmitMessage,
    RoomHeartbeatMessage,
)
from grafy_api.realtime.sessions import (
    CLOSE_SLOW_CONSUMER,
    OUTBOUND_QUEUE_MAXSIZE,
)

from apps.api.tests.realtime.unit.room_support import mock_socket as _mock_socket
from apps.api.tests.realtime.unit.room_support import session as _session


def test_presence_rate_limit_and_stale_sequence_are_dropped() -> None:
    async def exercise() -> None:
        hub = ProjectRoomHub(presence_max_updates_per_second=20.0)
        project_id = uuid4()
        session = _session(_mock_socket(), project_id=project_id)
        peer = _session(
            _mock_socket(),
            project_id=project_id,
            actor_id=UUID(int=12),
            display_name="Editor",
        )
        await hub.join(session)
        await hub.join(peer)
        await hub.register_presence(session)
        await hub.register_presence(peer)
        while not peer.outbound.empty():
            peer.outbound.get_nowait()

        first = await hub.apply_presence_update(
            session,
            PresenceUpdateSubmitMessage(
                presence_sequence=1, cursor=PresencePoint(x=1.0, y=2.0)
            ),
        )
        assert first is not None
        stale = await hub.apply_presence_update(
            session,
            PresenceUpdateSubmitMessage(
                presence_sequence=1, cursor=PresencePoint(x=9.0, y=9.0)
            ),
        )
        assert stale is None
        burst = await hub.apply_presence_update(
            session,
            PresenceUpdateSubmitMessage(
                presence_sequence=2, cursor=PresencePoint(x=3.0, y=4.0)
            ),
        )
        assert burst is None
        await hub.shutdown()

    asyncio.run(exercise())


def test_a_late_presence_update_cannot_recreate_a_closed_participant() -> None:
    async def exercise() -> None:
        hub = ProjectRoomHub()
        session = _session(_mock_socket(), project_id=uuid4())
        await hub.join(session)
        await hub.register_presence(session)
        first = await hub.apply_presence_update(
            session,
            PresenceUpdateSubmitMessage(
                presence_sequence=1, cursor=PresencePoint(x=3.0, y=4.0)
            ),
        )
        assert first is not None
        await hub.close_session(session, code=1000, reason="left")

        late = await hub.apply_presence_update(
            session,
            PresenceUpdateSubmitMessage(
                presence_sequence=2, cursor=PresencePoint(x=9.0, y=9.0)
            ),
        )
        assert late is None

        participants = await hub.participants_for(
            workspace_id=session.workspace_id, project_id=session.project_id
        )

        assert participants == []
        await hub.shutdown()

    asyncio.run(exercise())


def test_a_slow_consumer_is_disconnected_instead_of_growing_an_unbounded_queue() -> (
    None
):
    async def exercise() -> None:
        hub = ProjectRoomHub()
        websocket = _mock_socket()
        session = _session(websocket, project_id=uuid4())
        await hub.join(session)
        filler = RoomHeartbeatMessage(authorization_version=1)
        for _ in range(OUTBOUND_QUEUE_MAXSIZE):
            session.outbound.put_nowait(filler)

        await hub.deliver_private(
            session, RoomHeartbeatMessage(authorization_version=1)
        )

        assert session.closed is True
        websocket.close.assert_awaited()
        kwargs = websocket.close.await_args.kwargs
        assert kwargs["code"] == CLOSE_SLOW_CONSUMER[0]
        assert kwargs["reason"] == CLOSE_SLOW_CONSUMER[1]
        await hub.shutdown()

    asyncio.run(exercise())


def test_an_activated_session_has_exactly_one_fifo_writer() -> None:
    async def exercise() -> None:
        hub = ProjectRoomHub()
        websocket = _mock_socket()
        session = _session(websocket, project_id=uuid4())
        await hub.join(session)
        await hub.activate(session)

        blocked = asyncio.Event()

        async def blocking_send(payload: dict[str, Any]) -> None:
            del payload
            await blocked.wait()

        websocket.send_json.side_effect = blocking_send
        first = RoomHeartbeatMessage(authorization_version=1)
        second = RoomHeartbeatMessage(authorization_version=2)
        await hub.deliver_private(session, first)
        await hub.deliver_private(session, second)
        await asyncio.sleep(0.05)
        blocked.set()
        await asyncio.sleep(0.05)

        calls = websocket.send_json.await_args_list
        assert [call.args[0]["authorization_version"] for call in calls] == [1, 2]
        assert len(calls) == 2
        assert session.sender_task is not None
        await hub.shutdown()

    asyncio.run(exercise())


def test_closing_a_project_room_closes_every_participant() -> None:
    async def exercise() -> None:
        hub = ProjectRoomHub()
        project_id = uuid4()
        sessions = [
            _session(_mock_socket(), project_id=project_id, actor_id=UUID(int=number))
            for number in (1, 2)
        ]
        for session in sessions:
            await hub.join(session)
            await hub.register_presence(session)
        await hub.close_project(
            workspace_id=sessions[0].workspace_id, project_id=project_id
        )
        assert all(session.closed for session in sessions)

        participants = await hub.participants_for(
            workspace_id=sessions[0].workspace_id, project_id=project_id
        )

        assert participants == []
        await hub.shutdown()

    asyncio.run(exercise())
