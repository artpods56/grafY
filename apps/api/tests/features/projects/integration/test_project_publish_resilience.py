"""A failed room notification cannot undo a committed Project write."""

from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from grafy_api.features.projects import router
from grafy_api.realtime import publish
from grafy_client import wire
from grafy_testkit.api.runs import RoomHarness


@pytest.mark.parametrize("failure", ["command_lookup", "broadcast", "both_lookups"])
def test_command_survives_publication_failure(
    project_room: RoomHarness,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    failure: str,
) -> None:
    projects = project_room.api.projects
    workspace_id, project_id = project_room.workspace_id, project_room.project_id
    before = projects.get_project_head(
        workspace_id=workspace_id, project_id=project_id
    ).data
    token = project_room.api.workspaces.create_personal_access_token(
        workspace_id=workspace_id,
        body=wire.PersonalAccessTokenCreateRequest(
            label="editor",
            scopes=["view_project", "edit_project"],
            expires_at=datetime.now(UTC) + timedelta(hours=1),
        ),
    ).data.token
    resources = project_room.resources
    hub = resources.project_room_hub
    presence = AsyncMock(wraps=hub.apply_agent_activity)
    rederive = AsyncMock(wraps=resources.runs.project_changed)
    monkeypatch.setattr(hub, "apply_agent_activity", presence)
    monkeypatch.setattr(resources.runs, "project_changed", rederive)
    failed = AsyncMock(side_effect=RuntimeError(failure))
    if failure == "broadcast":
        monkeypatch.setattr(hub, "publish_accepted", failed)
    else:
        monkeypatch.setattr(publish, "actor_presentation_for", failed)
        if failure == "both_lookups":
            monkeypatch.setattr(router, "actor_presentation_for", failed)

    response = projects.submit_project_commands(
        workspace_id=workspace_id,
        project_id=project_id,
        headers=project_room.bearer(token),
        body=wire.SubmitProjectCommandRequest(
            command_id=uuid4(),
            room_epoch=before.room_epoch,
            observed_sequence=before.collaboration_sequence,
            commands=[
                wire.RenameProjectCommand(
                    kind="rename_project", name="Recorded", expected_name=before.name
                )
            ],
        ),
    )
    saved = projects.get_project_head(workspace_id=workspace_id, project_id=project_id)

    assert response.status_code == 200
    assert response.data.receipt.outcome == "accepted"
    assert saved.data == response.data.head
    assert saved.data.name == "Recorded"
    assert (
        f"project_http_command_publish_failed workspace_id={workspace_id} project_id={project_id}"
        in caplog.messages
    )
    if failure == "both_lookups":
        assert (
            f"agent_presence_publish_failed workspace_id={workspace_id} project_id={project_id}"
            in caplog.messages
        )
        presence.assert_not_awaited()
    else:
        presence.assert_awaited_once()
    rederive.assert_awaited_once_with(workspace_id=workspace_id, project_id=project_id)


def test_checkpoint_survives_failed_room_notification(
    project_room: RoomHarness,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    projects = project_room.api.projects
    workspace_id, project_id = project_room.workspace_id, project_room.project_id
    opened = projects.get_project_head(
        workspace_id=workspace_id, project_id=project_id
    ).data
    before = projects.submit_project_commands(
        workspace_id=workspace_id,
        project_id=project_id,
        body=wire.SubmitProjectCommandRequest(
            command_id=uuid4(),
            room_epoch=opened.room_epoch,
            observed_sequence=opened.collaboration_sequence,
            commands=[
                wire.RenameProjectCommand(
                    kind="rename_project", name="Drafted", expected_name=opened.name
                )
            ],
        ),
    ).data.head
    monkeypatch.setattr(
        project_room.resources.project_room_hub,
        "publish_checkpointed",
        AsyncMock(side_effect=RuntimeError("cannot notify room")),
    )

    response = projects.checkpoint_project(
        workspace_id=workspace_id,
        project_id=project_id,
        body=wire.CheckpointProjectRequest(
            expected_room_epoch=before.room_epoch,
            expected_sequence=before.collaboration_sequence,
        ),
    )
    saved = projects.get_project_head(workspace_id=workspace_id, project_id=project_id)

    assert response.status_code == 200
    assert response.data.checkpoint_revision == before.checkpoint_revision + 1
    assert saved.data == response.data.head
    assert (
        f"project_http_checkpoint_publish_failed workspace_id={workspace_id} project_id={project_id}"
        in caplog.messages
    )


def test_restore_survives_failed_epoch_reset_notification(
    project_room: RoomHarness,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    projects = project_room.api.projects
    workspace_id, project_id = project_room.workspace_id, project_room.project_id
    before = projects.get_project_head(
        workspace_id=workspace_id, project_id=project_id
    ).data
    current = projects.checkpoint_project(
        workspace_id=workspace_id,
        project_id=project_id,
        body=wire.CheckpointProjectRequest(
            expected_room_epoch=before.room_epoch,
            expected_sequence=before.collaboration_sequence,
        ),
    ).data.head
    resources = project_room.resources
    monkeypatch.setattr(
        resources.project_room_hub,
        "publish_rehydrate",
        AsyncMock(side_effect=RuntimeError("cannot rehydrate room")),
    )
    rederive = AsyncMock(wraps=resources.runs.project_changed)
    monkeypatch.setattr(resources.runs, "project_changed", rederive)

    response = projects.restore_project_checkpoint(
        workspace_id=workspace_id,
        project_id=project_id,
        revision=1,
        body=wire.CheckpointProjectRequest(
            expected_room_epoch=current.room_epoch,
            expected_sequence=current.collaboration_sequence,
        ),
    )
    saved = projects.get_project_head(workspace_id=workspace_id, project_id=project_id)

    assert response.status_code == 200
    assert response.data.checkpoint_revision == current.checkpoint_revision + 1
    assert saved.data == response.data.head
    assert saved.data.room_epoch != current.room_epoch
    assert (
        f"project_http_epoch_reset_failed workspace_id={workspace_id} project_id={project_id}"
        in caplog.messages
    )
    rederive.assert_awaited_once_with(workspace_id=workspace_id, project_id=project_id)
