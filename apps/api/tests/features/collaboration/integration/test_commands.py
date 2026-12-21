"""Command acceptance, rejection, replay and delivery across room participants."""

from typing import Any
from uuid import uuid4

import pytest
from grafy_core.domain.collaboration import (
    InGraphCommand,
    RenameProjectCommand,
    UpdateNodeConfigurationCommand,
)
from grafy_testkit.api.runs import (
    FLOW_GRAPH_ID,
    Room,
    RoomHarness,
    command_batch,
)

from apps.api.tests.features.collaboration.integration.room_support import (
    FIRST,
    SECOND,
    rename,
)
from apps.api.tests.features.collaboration.integration.room_support import (
    head_of as _head_of,
)


def test_two_sessions_converge_on_the_accepted_sequence_and_head(
    project_room: RoomHarness,
) -> None:
    project_id = project_room.project_id

    with project_room.open_room(project_id) as owner_room:
        owner_ready = owner_room.expect("room.ready")
        project_room.as_user(project_room.cast.editor.id)
        with project_room.open_room(project_id) as editor_room:
            editor_ready = editor_room.expect("room.ready")
            assert editor_ready["workspace_id"] == owner_ready["workspace_id"]
            assert editor_ready["project_id"] == owner_ready["project_id"]
            assert (
                editor_ready["head"]["collaboration_sequence"]
                == owner_ready["head"]["collaboration_sequence"]
            )

            command_id = uuid4()
            editor_room.send(
                command_batch(
                    editor_ready,
                    [
                        RenameProjectCommand(
                            name="Renamed live",
                            expected_name=editor_ready["head"]["name"],
                        )
                    ],
                    command_id=command_id,
                )
            )
            expected = editor_ready["head"]["collaboration_sequence"] + 1
            accepted = editor_room.expect("project.command.accepted")
            receipt = editor_room.expect("project.command.receipt")
            assert accepted["command_id"] == str(command_id)
            assert accepted["sequence"] == expected
            assert receipt["accepted_sequence"] == expected
            assert receipt["current_sequence"] == expected
            assert receipt["deduplicated"] is False

            owner_accepted = owner_room.until("project.command.accepted")
            assert owner_accepted["command_id"] == str(command_id)
            assert owner_accepted["sequence"] == expected
            assert [command["name"] for command in owner_accepted["commands"]] == [
                "Renamed live"
            ]
            assert owner_accepted["actor"]["actor_id"] == str(
                project_room.cast.editor.id
            )
            assert (
                owner_accepted["project_room_session_id"]
                == editor_ready["project_room_session_id"]
            )

    head = _head_of(project_room, project_id)
    assert head["collaboration_sequence"] == expected
    assert head["name"] == "Renamed live"


def test_a_command_the_document_refuses_is_answered_without_closing_the_room(
    project_room: RoomHarness,
) -> None:
    """An unapplicable batch is a rejection on one socket, not a closed room."""

    project_id = project_room.project_id

    with project_room.open_room(project_id) as room:
        ready = room.expect("room.ready")
        room.send(
            command_batch(
                ready,
                [
                    InGraphCommand(
                        graph_id=FLOW_GRAPH_ID,
                        command=UpdateNodeConfigurationCommand(
                            node_id="absent",
                            field="value",
                            value=2,
                            expected_value=1,
                        ),
                    )
                ],
            )
        )
        rejected = room.expect("project.command.rejected")
        assert rejected["error_code"] == "missing_node"
        assert "absent" in rejected["detail"]

        # The room survives its own rejection and keeps serving batches.
        room.send(rename(ready, "Still alive"))
        accepted = room.expect("project.command.accepted")

    assert [command["name"] for command in accepted["commands"]] == ["Still alive"]

    current_head = _head_of(project_room, project_id)

    assert current_head["name"] == "Still alive"


def test_a_batch_the_server_cannot_read_is_rejected_without_closing_the_room(
    project_room: RoomHarness,
) -> None:
    """A malformed batch is a rejection, not a protocol error.

    A cleared config field once left the wire without its ``value``. Closing the room
    for it handed the client the same batch to replay into every new socket, and the
    workbench sat in "Stale graph — read only" until a reload.
    """

    project_id = project_room.project_id

    with project_room.open_room(project_id) as room:
        ready = room.expect("room.ready")
        frame = command_batch(
            ready,
            [
                InGraphCommand(
                    graph_id=FLOW_GRAPH_ID,
                    command=UpdateNodeConfigurationCommand(
                        node_id="first", field="value", value=2
                    ),
                )
            ],
        )
        del frame["commands"][0]["command"]["value"]
        room.send(frame)

        rejected = room.expect("project.command.rejected")
        assert rejected["command_id"] == frame["command_id"]
        assert rejected["error_code"] == "invalid_command"
        assert "value" in rejected["detail"]

        room.send(rename(ready, "Still alive"))
        accepted = room.expect("project.command.accepted")

    assert [command["name"] for command in accepted["commands"]] == ["Still alive"]


def test_a_retried_command_replays_and_is_not_fanned_out_twice(
    project_room: RoomHarness,
) -> None:
    project_id = project_room.project_id
    submit: dict[str, Any] | None = None

    with project_room.open_room(project_id) as first_room:
        ready = first_room.expect("room.ready")
        submit = rename(ready, "Once only")
        first_room.send(submit)
        first_accepted = first_room.expect("project.command.accepted")

        receipt = first_room.expect("project.command.receipt")

        assert receipt["outcome"] == "accepted"
        accepted_sequence = first_accepted["sequence"]

    project_room.as_user(project_room.cast.editor.id)
    with project_room.open_room(project_id) as peer_room:
        peer_ready = peer_room.expect("room.ready")
        assert peer_ready["head"]["collaboration_sequence"] == accepted_sequence
        assert peer_ready["head"]["name"] == "Once only"

        project_room.as_user(project_room.cast.owner.id)
        with project_room.open_room(project_id) as retry_room:
            retry_ready = retry_room.expect("room.ready")
            assert retry_ready["head"]["collaboration_sequence"] == accepted_sequence
            retry_room.send(submit)
            replay = retry_room.expect("project.command.receipt")
            assert replay["outcome"] == "idempotent_replay"
            assert replay["deduplicated"] is True
            assert replay["accepted_sequence"] == accepted_sequence
            assert replay["current_sequence"] == accepted_sequence
            # A replay answers the caller alone. The peer's own next batch is the
            # barrier: everything the room will say about the replay has to precede
            # it, and none of it may name the replayed command.
            peer_room.send(
                command_batch(
                    peer_ready,
                    [
                        RenameProjectCommand(
                            name="Peer marker", expected_name="Once only"
                        )
                    ],
                )
            )
            accepted = _next_command_frame(peer_room, named=submit["command_id"])
            receipt = peer_room.expect("project.command.receipt")
            assert [command["name"] for command in accepted["commands"]] == [
                "Peer marker"
            ]
            assert accepted["sequence"] == accepted_sequence + 1
            assert receipt["accepted_sequence"] == accepted_sequence + 1

    head = _head_of(project_room, project_id)
    assert head["collaboration_sequence"] == accepted_sequence + 1
    assert head["name"] == "Peer marker"


def test_a_viewer_is_refused_a_batch_without_fanning_anything_out(
    project_room: RoomHarness,
) -> None:
    project_id = project_room.project_id

    with project_room.open_room(project_id) as owner_room:
        owner_ready = owner_room.expect("room.ready")
        project_room.as_user(project_room.cast.viewer.id)
        with project_room.open_room(project_id) as viewer_room:
            ready = viewer_room.expect("room.ready")
            assert "edit_project" not in ready["capabilities"]["capabilities"]
            refused = rename(ready, "Nope")
            viewer_room.send(refused)
            rejected = viewer_room.expect("project.command.rejected")
            assert rejected["error_code"] == "forbidden"

        owner_room.send(rename(owner_ready, "The owner's own"))
        accepted = _next_command_frame(owner_room, named=refused["command_id"])
        assert accepted["sequence"] == owner_ready["head"]["collaboration_sequence"] + 1


def test_an_accepted_batch_reaches_a_participant_that_did_not_send_it(
    project_room: RoomHarness,
) -> None:
    """The room's whole purpose: one accepted batch, every participant told."""

    project_id = project_room.project_id

    with project_room.open_room(project_id) as owner_room:
        project_room.as_user(project_room.cast.editor.id)
        with project_room.open_room(project_id) as editor_room:
            editor_ready = editor_room.expect("room.ready")
            owner_room.expect("room.ready")

            editor_room.send(rename(editor_ready, "Seen by both"))
            accepted = editor_room.expect("project.command.accepted")
            editor_room.expect("project.command.receipt")
            editor_room.expect("instances.changed")

            peer_accepted = owner_room.until("project.command.accepted")
            assert peer_accepted["command_id"] == accepted["command_id"]
            assert peer_accepted["sequence"] == accepted["sequence"]
            # The receipt is private to the submitter; the peer reads the accepted
            # batch and the instance delta the batch owes, with presence traffic
            # about the join in between.
            peer_changed = owner_room.until("instances.changed")
            assert peer_changed["head_sequence"] == accepted["sequence"]
            assert peer_changed["removed"] == []
            assert {item["node_id"] for item in peer_changed["changed"]} == {
                FIRST,
                SECOND,
            }


def _next_command_frame(room: Room, *, named: str, limit: int = 20) -> dict[str, Any]:
    """The participant's next accepted batch, failing on any frame naming `named`.

    Presence frames legitimately arrive between two batches, so this skips those. It
    does not tolerate a frame about `named`: a command this participant never sent
    must not be broadcast to it at all.
    """

    for _ in range(limit):
        frame = room.next()
        if frame.get("command_id") == named:
            pytest.fail(f"a command this participant never sent reached it: {frame}")
        if frame["type"] == "project.command.accepted":
            return frame
    raise AssertionError(f"no accepted batch within {limit} frames")
