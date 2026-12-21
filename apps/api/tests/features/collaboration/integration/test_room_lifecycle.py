"""Room cancellation, connection release and harness teardown."""

import asyncio
import threading
from pathlib import Path
from uuid import UUID

import pytest
from grafy_api.realtime.sessions import ProjectRoomSession
from grafy_api.shared.settings import Settings
from grafy_core.domain.collaboration import ProjectHead
from grafy_persistence.adapters.repositories.collaboration import (
    SqlCollaborationRepository,
)
from grafy_testkit.api.runs import (
    RoomHarness,
    room_harness,
)
from sqlalchemy.pool import QueuePool

from apps.api.tests.features.collaboration.integration.room_support import rename


def _registered_room_sessions(harness: RoomHarness) -> list[ProjectRoomSession]:
    hub = harness.resources.project_room_hub
    return hub._sessions.registered()  # pyright: ignore[reportPrivateUsage]


def test_a_room_cancelled_while_it_was_working_still_leaves(
    project_room: RoomHarness,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A room cancelled mid-command still leaves, and still tells the peer.

    This is the CI race itself. ``WebSocketTestSession.__exit__`` sends the disconnect and
    then cancels the session's task group, and when the endpoint is parked in work — here,
    a committed command — the cancellation, not the disconnect, is what ends it. A
    ``CancelledError`` is neither a ``WebSocketDisconnect`` nor an ``Exception``, so the
    departure written in those two arms never ran: the session stayed registered, its
    sender task outlived its socket, and the peer went on believing it was there.
    """

    project_id = project_room.project_id
    collaboration = project_room.resources.collaboration
    inside_a_command = asyncio.Event()
    abandoned = asyncio.Event()  # set by nobody: the command ends when the room does

    async def stuck_submit(*_args: object, **_kwargs: object) -> object:
        inside_a_command.set()
        await abandoned.wait()
        raise AssertionError("unreachable")

    monkeypatch.setattr(collaboration, "submit_commands", stuck_submit)

    with project_room.open_room(project_id) as owner_room:
        owner_room.expect("room.ready")
        project_room.as_user(project_room.cast.editor.id)
        editor = project_room.connect_room(project_id)
        editor.__enter__()
        ready = editor.receive_json()
        assert ready["type"] == "room.ready"
        owner_room.until("presence.join")

        editor.send_json(rename(ready, "Busy"))
        portal = project_room.client.portal
        assert portal is not None
        portal.call(inside_a_command.wait)

        # The way a client leaves in practice: the session is abandoned from the client
        # thread, which cancels the task the room is running on.
        failures: list[BaseException] = []

        def abandon() -> None:
            try:
                editor.__exit__(None, None, None)
            except BaseException as exc:  # noqa: BLE001 - reported below
                failures.append(exc)

        thread = threading.Thread(target=abandon, name="abandon-the-room")
        thread.start()
        thread.join(timeout=20)
        assert not thread.is_alive(), "abandoning the room never returned"
        assert failures == []

        leave = owner_room.until("presence.leave")
        assert leave["project_room_session_id"] == ready["project_room_session_id"]

    remaining_sessions = _registered_room_sessions(project_room)

    assert remaining_sessions == []


def test_a_room_abandoned_inside_a_transaction_returns_its_connection(
    project_room: RoomHarness,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Leaving a room does not cancel its owned instance publication.

    Hold a real read open after command acceptance, then abandon the socket. The
    room must return while publication remains in flight. Release the read and
    await the service-owned tasks before checking that their connections are back.
    """

    database = project_room.resources.database
    pool = database.engine.pool
    real_get_head = SqlCollaborationRepository.get_head
    transaction_open = asyncio.Event()
    abandoned = (
        asyncio.Event()
    )  # the owned publication is released after the room leaves
    holding = False

    async def read_then_wait(
        self: SqlCollaborationRepository,
        workspace_id: UUID,
        project_id: UUID,
    ) -> ProjectHead | None:
        head = await real_get_head(self, workspace_id, project_id)
        if holding:
            transaction_open.set()
            await abandoned.wait()
        return head

    monkeypatch.setattr(SqlCollaborationRepository, "get_head", read_then_wait)

    project_room.as_user(project_room.cast.owner.id)
    session = project_room.connect_room(project_room.project_id)
    session.__enter__()
    ready = session.receive_json()
    assert ready["type"] == "room.ready"

    holding = True
    session.send_json(rename(ready, "Abandoned mid-read"))
    portal = project_room.client.portal
    assert portal is not None
    portal.call(transaction_open.wait)

    exits: list[BaseException] = []

    def leave_without_saying_goodbye() -> None:
        try:
            session.__exit__(None, None, None)
        except BaseException as exc:  # noqa: BLE001 - reported below
            exits.append(exc)

    thread = threading.Thread(
        target=leave_without_saying_goodbye, name="abandon-the-room"
    )
    thread.start()
    thread.join(timeout=20)
    holding = False
    assert not thread.is_alive(), (
        "the room waited on its own database to be allowed to die"
    )
    assert exits == []

    # The close was handed over rather than lost: settling the database's own list is what the
    # application does before it disposes the engine, and the connection is expected back.
    async def settle_and_look_around() -> tuple[int, list[str]]:
        # Publication outlives the departed room, so let its read finish and join
        # the service-owned task before asking whether its connection returned.
        runtimes = project_room.resources.runs._projects.active  # pyright: ignore[reportPrivateUsage]
        runtime = runtimes[(project_room.workspace_id, project_room.project_id)]
        publishing = runtime.publish_task
        abandoned.set()
        if publishing is not None:
            await publishing
        # Room departure also starts a checkpoint that may still own a connection.
        await project_room.resources.auto_checkpointer.shutdown()
        await database.cleanups.settle()
        here = asyncio.current_task()
        lingering = [
            task.get_name()
            for task in asyncio.all_tasks()
            if task is not here
            and not task.done()
            and (
                "unit-of-work-cleanup" in task.get_name()
                or "terminate" in task.get_name()
            )
        ]
        return database.cleanups.pending, lingering

    portal = project_room.client.portal
    assert portal is not None
    pending, lingering = portal.call(settle_and_look_around)
    assert isinstance(pool, QueuePool)
    assert pool.checkedout() == 0, pool.status()
    assert pending == 0
    # The CI failure was not a wrong assertion: the test passed and its teardown never
    # returned, because a close left on the loop was cancelled by whoever closed it and then
    # waited for ever. Nothing that owes this database something may still be running here.
    assert lingering == []

    remaining_sessions = _registered_room_sessions(project_room)

    assert remaining_sessions == []


@pytest.mark.timeout(60)
def test_a_room_the_test_forgot_to_close_cannot_outlive_the_harness(
    tmp_path: Path, settings: Settings
) -> None:
    """A session left open is the one thing that makes teardown never return.

    ``TestClient.__exit__`` joins the thread running the app, and an open room session is a
    task on that loop which only the session's own ``__exit__`` will cancel. The CI job died
    exactly there: the test thread in ``thread.join()``, the app loop idle, 45 minutes gone
    and nothing printed. The cap is the point of the marker — if this regresses it names
    itself in a minute instead of eating the job.
    """

    with room_harness(tmp_path, settings, concurrency=4) as harness:
        session = harness.connect_room(harness.project_id)
        session.__enter__()

        frame = session.receive_json()

        assert frame["type"] == "room.ready"
        # The test forgets it: no ``with``, no ``__exit__``. The harness owns what it
        # handed out, so it closes the room on the way out.
        assert harness.open_sessions == [session]

    # Reaching this line is the claim: leaving the harness returned.
    assert harness.open_sessions == []
