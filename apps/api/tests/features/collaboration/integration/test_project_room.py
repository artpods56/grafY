"""Project room admission, initial state and ordering during a join."""

import asyncio
import threading
from queue import Queue
from typing import Any, cast
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from grafy_core.domain.collaboration import RenameProjectCommand
from grafy_core.domain.identity import ActorContext
from grafy_testkit.api.runs import (
    FLOW_GRAPH_ID,
    RoomHarness,
    command_batch,
)
from starlette.testclient import WebSocketDenialResponse

from apps.api.tests.features.collaboration.integration.room_support import (
    FIRST,
    SECOND,
)


def test_ready_admits_a_member_with_the_state_it_cannot_get_elsewhere(
    project_room: RoomHarness,
) -> None:
    project_id = project_room.project_id

    with project_room.open_room(project_id) as room:
        ready = room.expect("room.ready")

    assert ready["protocol_version"] == 1
    assert ready["workspace_id"] == str(project_room.workspace_id)
    assert ready["project_id"] == str(project_id)
    assert ready["actor"]["actor_id"] == str(project_room.cast.owner.id)
    assert ready["actor"]["display_name"] == "Owner"
    assert ready["capabilities"]["authorization_version"] >= 1
    assert "edit_project" in ready["capabilities"]["capabilities"]
    head = ready["head"]
    # The opening batch is checkpoint 1 at sequence 0; the Graph added by the fixture is
    # the one accepted batch since, and nothing was checkpointed after it.
    assert head["collaboration_sequence"] == 1
    assert head["checkpoint_sequence"] == 0
    assert head["checkpoint_revision"] == 1
    assert [graph["id"] for graph in head["document"]["graphs"]] == [
        "main",
        FLOW_GRAPH_ID,
    ]
    assert ready["active_runs"] == []
    assert [(item["node_id"], item["state"]) for item in ready["instances"]] == [
        (FIRST, "stale"),
        (SECOND, "stale"),
    ]
    assert len(ready["participants"]) == 1
    assert (
        ready["participants"][0]["project_room_session_id"]
        == ready["project_room_session_id"]
    )


def test_the_room_rejects_another_origins_page(project_room: RoomHarness) -> None:
    with pytest.raises(WebSocketDenialResponse) as denied:
        with project_room.open_room(
            project_room.project_id, origin="http://evil.example"
        ):
            pass
    assert denied.value.status_code == 403


def test_the_room_rejects_someone_who_is_not_a_member(
    project_room: RoomHarness,
) -> None:
    project_room.as_user(project_room.cast.stranger.id)
    with pytest.raises(WebSocketDenialResponse) as denied:
        with project_room.open_room(project_room.project_id):
            pass
    assert denied.value.status_code == 404


def test_the_room_rejects_a_project_of_another_workspace(
    project_room: RoomHarness,
) -> None:
    """The stranger's Workspace holds a Project too; ours is not readable there."""

    with pytest.raises(WebSocketDenialResponse) as denied:
        with project_room.open_room(
            project_room.project_id, workspace_id=project_room.foreign_workspace_id
        ):
            pass
    assert denied.value.status_code == 404


def test_a_batch_committed_while_the_join_snapshot_is_taken_is_not_missed(
    project_room: RoomHarness,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The head snapshot and the live fanout cannot leave a participant behind.

    A join registers with the hub, reads the head, then sends ``room.ready``. A batch
    that another participant commits inside that window has to arrive afterwards, and
    it has to arrive instead of nothing at all: the joiner would otherwise hold a head
    it never learns has moved.
    """

    project_id = project_room.project_id
    collaboration = cast(FastAPI, project_room.client.app).state.resources.collaboration
    original = collaboration.get_head
    snapshot_taken = threading.Event()
    release_snapshot = threading.Event()

    joining_as = project_room.cast.owner.id

    async def get_head_after_snapshot(
        *, actor: ActorContext, workspace_id: UUID, project_id: UUID
    ):
        head = await original(
            actor=actor, workspace_id=workspace_id, project_id=project_id
        )
        if actor.user_id != joining_as:
            # Only the joining participant is held inside the snapshot window. Held
            # for everyone, the participant that is about to commit the raced batch
            # would be stuck in the same window it is supposed to race.
            return head
        snapshot_taken.set()
        await asyncio.to_thread(release_snapshot.wait)
        return head

    monkeypatch.setattr(collaboration, "get_head", get_head_after_snapshot)

    frames: Queue[dict[str, Any]] = Queue()
    failures: Queue[BaseException] = Queue()
    joined = threading.Event()

    def join_and_read() -> None:
        try:
            with project_room.open_room(project_id) as room:
                frames.put(room.next())
                joined.set()
                frames.put(room.until("project.command.accepted"))
        except BaseException as exc:  # noqa: BLE001 - reported to the test thread
            failures.put(exc)
            joined.set()

    receiver = threading.Thread(target=join_and_read, daemon=True)
    receiver.start()
    try:
        captured = snapshot_taken.wait(10)

        assert captured, "the join never read the head"
        project_room.as_user(project_room.cast.editor.id)
        with project_room.open_room(project_id) as editor_room:
            editor_ready = editor_room.expect("room.ready")
            observed = editor_ready["head"]["collaboration_sequence"]
            raced_id = uuid4()
            editor_room.send(
                command_batch(
                    editor_ready,
                    [
                        RenameProjectCommand(
                            name="Committed during join",
                            expected_name=editor_ready["head"]["name"],
                        )
                    ],
                    command_id=raced_id,
                )
            )
            raced_sequence = editor_room.expect("project.command.accepted")["sequence"]
    finally:
        release_snapshot.set()

    did_join = joined.wait(10)

    assert did_join, "the room never finished joining"
    if not failures.empty():
        raise failures.get_nowait()
    ready = frames.get(timeout=10)
    assert ready["type"] == "room.ready"
    assert ready["head"]["collaboration_sequence"] == observed

    if not failures.empty():
        raise failures.get_nowait()
    accepted = frames.get(timeout=10)
    assert accepted["command_id"] == str(raced_id)
    assert accepted["sequence"] == raced_sequence
    assert [command["name"] for command in accepted["commands"]] == [
        "Committed during join"
    ]
