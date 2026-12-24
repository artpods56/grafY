"""Explicit and automatic checkpoints, including the last participant leaving."""

import threading
from pathlib import Path
from uuid import UUID

import pytest
from grafy_api.shared.settings import Settings
from grafy_client import wire
from grafy_core.application.collaboration import CollaborationService
from grafy_core.application.collaboration.outcomes import CheckpointOutcome
from grafy_testkit.api.app import with_setting_values
from grafy_testkit.api.runs import (
    RoomHarness,
    room_harness,
)

from apps.api.tests.features.collaboration.integration.room_support import (
    head_of as _head_of,
)
from apps.api.tests.features.collaboration.integration.room_support import rename


def test_explicit_checkpoint_broadcasts_metadata_to_every_room_member(
    project_room: RoomHarness,
) -> None:
    project_id = project_room.project_id
    url = (
        f"/v1/workspaces/{project_room.workspace_id}/projects/{project_id}/checkpoints"
    )
    with project_room.open_room(project_id) as author:
        head = author.expect("room.ready")["head"]
        with project_room.open_room(project_id) as peer:
            peer.expect("room.ready")
            author.send(rename({"head": head}, "Ready to snapshot"))
            accepted = author.until("project.command.accepted")
            body = {
                "expected_room_epoch": accepted["room_epoch"],
                "expected_sequence": accepted["sequence"],
            }

            stale = project_room.api.raw.post(
                url, json={**body, "expected_sequence": 0}
            )
            assert stale.status_code == 409, stale.text
            response = project_room.api.projects.checkpoint_project(
                workspace_id=project_room.workspace_id,
                project_id=project_id,
                body=wire.CheckpointProjectRequest.model_validate(body),
            )
            assert response.status_code == 200, response.text
            frame = {
                "type": "project.checkpointed",
                "protocol_version": 2,
                "room_epoch": head["room_epoch"],
                "checkpoint_sequence": accepted["sequence"],
                "checkpoint_revision": 2,
            }
            author_frame = author.until("project.checkpointed")
            peer_frame = peer.until("project.checkpointed")

            assert author_frame == frame
            assert peer_frame == frame

            repeat = project_room.api.projects.checkpoint_project(
                workspace_id=project_room.workspace_id,
                project_id=project_id,
                body=wire.CheckpointProjectRequest.model_validate(body),
            )
            assert repeat.response.json() == response.response.json()


@pytest.mark.parametrize("transport", ["websocket", "rest"])
def test_automatic_checkpoint_broadcasts_after_command_acceptance(
    tmp_path: Path, settings: Settings, transport: str
) -> None:
    configured = with_setting_values(
        settings,
        graph_room_auto_checkpoint_idle_seconds=0,
        graph_room_auto_checkpoint_max_commands=1,
    )
    with room_harness(tmp_path, configured) as harness:
        project_id = harness.project_id
        with harness.open_room(project_id) as room:
            ready = room.expect("room.ready")
            batch = rename(ready, "Live saved")
            if transport == "websocket":
                room.send(batch)
            else:
                response = harness.api.projects.submit_project_commands(
                    workspace_id=harness.workspace_id,
                    project_id=project_id,
                    body=wire.SubmitProjectCommandRequest.model_validate(
                        {
                            key: value
                            for key, value in batch.items()
                            if key not in ("type", "protocol_version")
                        }
                    ),
                )
                assert response.status_code == 200, response.text

            frame = room.until("project.checkpointed")
            assert frame["room_epoch"] == ready["head"]["room_epoch"]
            assert (
                frame["checkpoint_sequence"]
                == ready["head"]["collaboration_sequence"] + 1
            )
            assert frame["checkpoint_revision"] == 2
            head = _head_of(harness, project_id)
            assert head["name"] == "Live saved"
            assert head["checkpoint_sequence"] == head["collaboration_sequence"]


def test_last_room_departure_checkpoints_pending_edits(
    tmp_path: Path, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    persisted = threading.Event()
    checkpoint = CollaborationService.checkpoint_head_if_needed

    async def checkpoint_and_signal(
        self: CollaborationService, *, workspace_id: UUID, project_id: UUID
    ) -> CheckpointOutcome | None:
        outcome = await checkpoint(
            self, workspace_id=workspace_id, project_id=project_id
        )
        if outcome is not None:
            persisted.set()
        return outcome

    monkeypatch.setattr(
        CollaborationService, "checkpoint_head_if_needed", checkpoint_and_signal
    )
    configured = with_setting_values(
        settings,
        graph_room_auto_checkpoint_idle_seconds=0,
        graph_room_auto_checkpoint_max_commands=0,
    )
    with room_harness(tmp_path, configured) as harness:
        project_id = harness.project_id
        with harness.open_room(project_id) as room:
            ready = room.expect("room.ready")
            room.send(rename(ready, "Last participant"))
            accepted = room.until("project.command.accepted")
            room.until("project.command.receipt")

            initial_head = _head_of(harness, project_id)

            assert initial_head["checkpoint_sequence"] == 0
            assert not persisted.is_set()

        did_persist = persisted.wait(20)

        assert did_persist, "leaving the room did not persist its checkpoint"
        head = _head_of(harness, project_id)
        assert head["name"] == "Last participant"
        assert head["checkpoint_sequence"] == accepted["sequence"]
