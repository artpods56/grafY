"""Run history keeps its own names, even after Library and canvas edits."""

from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from grafy_client import wire
from grafy_testkit.api.runs import RoomHarness


@pytest.fixture
def gazetteer(project_room: RoomHarness) -> UUID:
    api = project_room.api
    workspace_id = project_room.workspace_id
    project_id = project_room.project_id
    text = api.artifacts.create_artifact(
        workspace_id=workspace_id,
        body=wire.CreateArtifactRequest(
            artifact_type="scalar.text", payload={"value": "Краків"}
        ),
    ).data
    api.library.save_library_artifact_from_artifact(
        workspace_id=workspace_id,
        body=wire.SaveArtifactRequest(
            artifact_id=text.artifact_id, name="Galicja 1900"
        ),
    )
    head = api.projects.get_project_head(
        workspace_id=workspace_id, project_id=project_id
    ).data
    api.projects.submit_project_commands(
        workspace_id=workspace_id,
        project_id=project_id,
        body=wire.SubmitProjectCommandRequest(
            command_id=uuid4(),
            room_epoch=head.room_epoch,
            observed_sequence=head.collaboration_sequence,
            commands=[
                wire.AddNodeCommand(
                    kind="add_node",
                    node=wire.CanvasNodeDraft(
                        kind="builtin",
                        id="transliterate",
                        operator_id="text.transliterate_cyrillic",
                        operator_version=1,
                        position=wire.GraphPoint(x=0, y=0),
                    ),
                ),
                wire.AddOriginCommand(
                    kind="add_origin",
                    origin=wire.CanvasOrigin(
                        id="gazetteer",
                        to_node="transliterate",
                        to_port="text",
                        value=wire.ArtifactRef(
                            artifact_id=text.artifact_id,
                            artifact_type=text.artifact_type,
                            schema_version=text.schema_version,
                            content_hash=text.content_hash,
                        ),
                    ),
                ),
            ],
        ),
    )
    return text.artifact_id


def test_a_cached_run_captures_the_new_name_without_rewriting_history(
    project_room: RoomHarness, gazetteer: UUID
) -> None:
    api = project_room.api
    workspace_id = project_room.workspace_id
    project_id = project_room.project_id
    demand = wire.StartRunRequest(
        targets=[wire.RunTargetRequest(node_id="transliterate")]
    )

    first = api.runs.start_run(
        workspace_id=workspace_id, project_id=project_id, body=demand
    ).data

    assert first.source_names == ["Galicja 1900"]

    with project_room.open_room(project_id) as room:
        room.expect("room.ready")
        api.library.rename_library_artifact(
            workspace_id=workspace_id,
            artifact_id=gazetteer,
            body=wire.RenameLibraryArtifactRequest(name="Spis miejscowości 1900"),
        )
        project_room.runner.release("transliterate")
        finished = room.until("run.finished")

    assert finished["status"] == "succeeded"

    second = api.runs.start_run(
        workspace_id=workspace_id, project_id=project_id, body=demand
    ).data
    history = api.runs.list_runs(workspace_id=workspace_id, project_id=project_id).data
    detail = api.runs.get_run(
        workspace_id=workspace_id, project_id=project_id, run_id=first.id
    ).data

    assert second.status == "succeeded"
    assert project_room.runner.calls == ["transliterate"]
    assert second.source_names == ["Spis miejscowości 1900"]
    assert [row.source_names for row in history.runs] == [
        ["Spis miejscowości 1900"],
        ["Galicja 1900"],
    ]
    assert detail.source_names == ["Galicja 1900"]


def test_deleted_input_keeps_its_name_on_a_cancelled_run(
    project_room: RoomHarness, gazetteer: UUID
) -> None:
    api = project_room.api
    workspace_id = project_room.workspace_id
    project_id = project_room.project_id
    run = api.runs.start_run(
        workspace_id=workspace_id,
        project_id=project_id,
        body=wire.StartRunRequest(
            targets=[wire.RunTargetRequest(node_id="transliterate")]
        ),
    ).data
    cancelled = api.runs.cancel_run(
        workspace_id=workspace_id, project_id=project_id, run_id=run.id
    ).data

    assert cancelled.source_names == ["Galicja 1900"]

    head = api.projects.get_project_head(
        workspace_id=workspace_id, project_id=project_id
    ).data
    api.projects.submit_project_commands(
        workspace_id=workspace_id,
        project_id=project_id,
        body=wire.SubmitProjectCommandRequest(
            command_id=uuid4(),
            room_epoch=head.room_epoch,
            observed_sequence=head.collaboration_sequence,
            commands=[
                wire.RemoveOriginsCommand(
                    kind="remove_origins", origin_ids=["gazetteer"]
                )
            ],
        ),
    )
    deleted = api.library.delete_library_artifact(
        workspace_id=workspace_id, artifact_id=gazetteer
    )
    detail = api.runs.get_run(
        workspace_id=workspace_id, project_id=project_id, run_id=run.id
    ).data

    assert deleted.status_code == 204
    assert detail.source_names == ["Galicja 1900"]


@pytest.mark.usefixtures("gazetteer")
def test_a_run_only_token_cannot_read_source_names(project_room: RoomHarness) -> None:
    api = project_room.api
    workspace_id = project_room.workspace_id
    project_id = project_room.project_id
    token = api.workspaces.create_personal_access_token(
        workspace_id=workspace_id,
        body=wire.PersonalAccessTokenCreateRequest(
            label="run-history",
            scopes=["view_project", "view_runs", "start_run", "cancel_run"],
            expires_at=datetime.now(UTC) + timedelta(hours=1),
        ),
    ).data
    headers = project_room.bearer(token.token)

    started = api.runs.start_run(
        workspace_id=workspace_id,
        project_id=project_id,
        headers=headers,
        body=wire.StartRunRequest(
            targets=[wire.RunTargetRequest(node_id="transliterate")]
        ),
    )
    listed = api.runs.list_runs(
        workspace_id=workspace_id, project_id=project_id, headers=headers
    )
    detail = api.runs.get_run(
        workspace_id=workspace_id,
        project_id=project_id,
        run_id=started.data.id,
        headers=headers,
    )
    cancelled = api.runs.cancel_run(
        workspace_id=workspace_id,
        project_id=project_id,
        run_id=started.data.id,
        headers=headers,
    )

    for response in (started, listed, detail, cancelled):
        assert "Galicja 1900" not in response.text
    assert listed.data.runs[0].source_names is None

    owner = api.runs.get_run(
        workspace_id=workspace_id, project_id=project_id, run_id=started.data.id
    ).data

    assert owner.source_names == ["Galicja 1900"]
