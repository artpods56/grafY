"""Sender exits and shutdown with cooperative and uncooperative sockets."""

import asyncio
from typing import Any
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
from grafy_api.realtime import sender as sender_module
from grafy_api.realtime.hub import ProjectRoomHub
from grafy_api.realtime.protocol import RoomHeartbeatMessage
from starlette.websockets import WebSocketDisconnect

from apps.api.tests.realtime.unit.room_support import mock_socket as _mock_socket
from apps.api.tests.realtime.unit.room_support import raising_socket as _raising_socket
from apps.api.tests.realtime.unit.room_support import session as _session


@pytest.mark.parametrize(
    ("socket", "label"),
    [
        (_raising_socket(), "a socket that raised"),
        (_raising_socket(disconnected=True), "a socket already closed"),
        (
            _raising_socket(error=WebSocketDisconnect(code=1000, reason="gone")),
            "a client that disconnected",
        ),
    ],
    ids=lambda value: value if isinstance(value, str) else "",
)
def test_a_sender_that_stops_takes_its_session_out_of_the_room(
    socket: AsyncMock, label: str
) -> None:
    """However the single writer stops, that participant is finished with the room.

    The three quiet exits used to `return` and leave the session registered: still in
    presence, still fanned out to, its queue filling with frames no one will ever send —
    and its peers never told. An error path already closed the session; the quiet ones
    ({label}) did not.
    """

    async def exercise() -> None:
        hub = ProjectRoomHub()
        project_id = uuid4()
        dying = _session(socket, project_id=project_id)
        peer_socket = _mock_socket()
        peer = _session(peer_socket, project_id=project_id, actor_id=UUID(int=12))
        told_peer = asyncio.Event()

        async def record_frame(payload: dict[str, Any]) -> None:
            if payload.get("type") == "presence.leave":
                told_peer.set()

        peer_socket.send_json.side_effect = record_frame
        for participant in (dying, peer):
            await hub.join(participant)
            await hub.register_presence(participant)
            await hub.activate(participant)

        await hub.publish_model(
            workspace_id=dying.workspace_id,
            project_id=project_id,
            message=RoomHeartbeatMessage(authorization_version=1),
        )
        # The sender stopping is the event to wait on, and it is the last thing the
        # retirement yields on: the session is marked dead, dropped from the room and its
        # peers offered `presence.leave` before the sender is awaited. The deadline is a
        # failure guard, not the mechanism — a hub that never finishes its sender is what
        # this test is for, and it must name itself rather than hang.
        assert dying.sender_task is not None, label
        await asyncio.wait_for(asyncio.wait({dying.sender_task}), timeout=5)
        await asyncio.wait_for(told_peer.wait(), timeout=5)

        assert dying.closed is True, label
        assert dying.sender_task.done(), label
        # The peer being told is the outward half of the claim. That frame leaves through
        # the peer's own sender, so the peer's socket is where the event is; the hub's
        # queue is not, because that sender is consuming it as fast as it is offered.
        remaining = await hub.participants_for(
            workspace_id=dying.workspace_id, project_id=project_id
        )
        assert [item.project_room_session_id for item in remaining] == [
            peer.project_room_session_id
        ], label
        delivered: list[dict[str, Any]] = [
            call.args[0] for call in peer_socket.send_json.await_args_list
        ]
        assert "presence.leave" in [frame["type"] for frame in delivered], (
            label,
            delivered,
        )
        await hub.shutdown()

    asyncio.run(exercise())


def test_hub_shutdown_waits_for_the_sender_it_cancelled() -> None:
    """Shutdown returns with the sender finished, not merely asked to stop.

    A sender that was only cancelled is still a live task when the hub is done with it,
    and the code that closes the event loop afterwards waits for every task on it without
    a deadline of its own. That is how a room becomes a process that cannot be stopped.
    """

    async def exercise() -> None:
        hub = ProjectRoomHub()
        writing = asyncio.Event()  # the sender has reached the socket
        silent_peer = asyncio.Event()  # and the socket is not going to answer

        async def parked_send(_payload: dict[str, Any]) -> None:
            writing.set()
            await silent_peer.wait()

        websocket = _mock_socket()
        websocket.send_json.side_effect = parked_send
        session = _session(websocket, project_id=uuid4())
        await hub.join(session)
        await hub.activate(session)
        await hub.deliver_private(
            session, RoomHeartbeatMessage(authorization_version=1)
        )
        await writing.wait()

        # Bounded so a hub that waits forever says so; the sender is parked on an event
        # with no timeout of its own, so nothing here is timed by a clock.
        await asyncio.wait_for(hub.shutdown(), timeout=2)

        assert session.sender_task is not None
        assert session.sender_task.done()

    asyncio.run(exercise())


def test_hub_shutdown_does_not_wait_forever_on_a_sender_that_ignores_cancellation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The deadline is the last resort, and it is loud.

    A sender that swallows its cancellation must cost a bounded wait and a log line, not
    the process. Silence here is a container that gets SIGKILLed with no explanation.
    """

    async def exercise() -> None:
        monkeypatch.setattr(sender_module, "SENDER_STOP_TIMEOUT_SECONDS", 0.05)
        hub = ProjectRoomHub()
        writing = asyncio.Event()
        let_go = asyncio.Event()

        async def unstoppable(_payload: dict[str, Any]) -> None:
            """A sender that swallows its cancellation and parks again, on an event.

            No clock in it: every cancellation the hub sends returns it to `let_go`, so the
            only thing that ever ends this task is the release the test performs.
            """

            writing.set()
            while True:
                try:
                    await let_go.wait()
                    return
                except asyncio.CancelledError:
                    continue

        websocket = _mock_socket()
        websocket.send_json.side_effect = unstoppable
        session = _session(websocket, project_id=uuid4())
        await hub.join(session)
        await hub.activate(session)
        await hub.deliver_private(
            session, RoomHeartbeatMessage(authorization_version=1)
        )
        await writing.wait()
        runaway = session.sender_task
        assert runaway is not None

        # The hub's own logger is what must speak. Reading it here rather than through the
        # test session's log capture keeps this about the hub: which records a pytest run
        # happens to collect into one process is not this test's subject, and it made the
        # claim fail or pass on suite composition.
        reported: list[str] = []

        class Recorder:
            def __getattr__(self, _level: str):
                def record(message: str, *args: object) -> None:
                    reported.append(message % args if args else str(message))

                return record

        monkeypatch.setattr(sender_module, "logger", Recorder())
        try:
            await asyncio.wait_for(hub.shutdown(), timeout=2)

            giving_up = [
                line for line in reported if line.startswith("graph_room_sender_failed")
            ]
            assert len(giving_up) == 1, giving_up
            assert "sender_did_not_stop" in giving_up[0]
        finally:
            # Nothing here outlives the test. A sender this hub gave up on is exactly the
            # task that makes a loop's final cleanup wait forever, so it is released and
            # reaped whether the assertions held or not.
            let_go.set()
            runaway.cancel()
            await asyncio.wait({runaway}, timeout=2)

    asyncio.run(exercise())
