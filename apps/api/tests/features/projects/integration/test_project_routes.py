"""Project routes: the browser, the head, command batches, checkpoints, filing."""

import logging
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from grafy_client import wire
from grafy_client.errors import error_body
from grafy_core.domain.identity import WorkspaceCapability
from grafy_testkit.api.app import override_workspace_pat
from grafy_testkit.api.sdk import TestSDK
from grafy_testkit.identity import WORKSPACE_ID


def _graph(
    document: wire.ProjectDocument_Output, graph_id: str
) -> wire.GraphDefinition_Output:
    return next(graph for graph in document.graphs if graph.id == graph_id)


def test_create_opens_a_project_with_one_graph_and_its_first_checkpoint(
    builtin_sdk: TestSDK,
) -> None:
    projects = builtin_sdk.projects
    request = wire.CreateProjectRequest(name="  Field notes  ")

    created = projects.create_project(workspace_id=WORKSPACE_ID, body=request).data
    head = projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=created.id
    ).data
    listed = projects.list_projects(workspace_id=WORKSPACE_ID).data.projects
    detail = projects.get_project(workspace_id=WORKSPACE_ID, project_id=created.id)

    assert created.name == "Field notes"
    assert head.project_id == created.id
    assert head.name == "Field notes"
    # A staged Project is durable before anyone edits it: the first batch is
    # accepted at sequence 1 against checkpoint 1.
    assert head.collaboration_sequence == 0
    assert head.checkpoint_sequence == 0
    assert head.checkpoint_revision == 1
    assert [graph.id for graph in head.document.graphs] == ["main"]
    assert [item.id for item in listed] == [created.id]
    assert listed[0].name == "Field notes"
    assert listed[0].revision == 1
    assert listed[0].draft_pending is False
    assert detail.data.name == "Field notes"


def test_create_replays_only_the_promise_it_was_given(
    builtin_sdk: TestSDK,
) -> None:
    projects = builtin_sdk.projects
    project_id, command_id = uuid4(), uuid4()
    payload = wire.CreateProjectRequest(
        name="Replayed", project_id=project_id, command_id=command_id
    )

    first = projects.create_project(workspace_id=WORKSPACE_ID, body=payload).data
    replay = projects.create_project(workspace_id=WORKSPACE_ID, body=payload).data
    # A second promise under the ids of a creation that already happened is a client
    # bug, not a retry: the batch it replays is a different batch.
    mismatch = builtin_sdk.raw.post(
        f"/v1/workspaces/{WORKSPACE_ID}/projects",
        json=payload.model_copy(update={"name": "Mismatched"}).model_dump(mode="json"),
    )
    listing = projects.list_projects(workspace_id=WORKSPACE_ID)

    assert (first.id, replay.id) == (project_id, project_id)
    assert listing.data.projects[0].id == project_id
    assert mismatch.status_code == 409


def test_creation_with_a_command_id_requires_a_project_id(builtin_sdk: TestSDK) -> None:
    unpaired = builtin_sdk.raw.post(
        f"/v1/workspaces/{WORKSPACE_ID}/projects",
        json={"name": "Unpaired", "command_id": str(uuid4())},
    )

    assert unpaired.status_code == 422


def test_command_batch_is_accepted_or_rejected_as_a_whole(
    builtin_sdk: TestSDK,
) -> None:
    projects = builtin_sdk.projects
    created = builtin_sdk.projects.create_project(
        workspace_id=WORKSPACE_ID, body=wire.CreateProjectRequest(name="Whole batch")
    ).data
    head = projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=created.id
    ).data

    accepted = projects.submit_project_commands(
        workspace_id=WORKSPACE_ID,
        project_id=created.id,
        body=wire.SubmitProjectCommandRequest(
            command_id=uuid4(),
            room_epoch=head.room_epoch,
            observed_sequence=head.collaboration_sequence,
            commands=[
                wire.RenameProjectCommand(
                    kind="rename_project",
                    name="Renamed once",
                    expected_name="Whole batch",
                ),
                wire.AddGraphCommand(kind="add_graph", graph_id="notes", name="Notes"),
                wire.InGraphCommand(
                    kind="in_graph",
                    graph_id="notes",
                    command=wire.AddNodeCommand(
                        kind="add_node",
                        node=wire.GraphNode(
                            kind="builtin",
                            id="source",
                            operator_id="text.input",
                            operator_version=1,
                            config={"text": "draft"},
                            position=wire.GraphPoint(x=0, y=0),
                        ),
                    ),
                ),
            ],
        ),
    ).data

    # One batch, one step: three commands, one collaboration sequence.
    assert accepted.head.collaboration_sequence == head.collaboration_sequence + 1
    assert accepted.head.name == "Renamed once"
    assert accepted.receipt.outcome == "accepted"
    assert accepted.receipt.accepted_sequence == accepted.head.collaboration_sequence
    assert accepted.receipt.deduplicated is False
    assert [graph.id for graph in accepted.head.document.graphs] == ["main", "notes"]
    notes = _graph(accepted.head.document, "notes")
    assert [node.id for node in notes.document.nodes] == ["source"]

    rejected = builtin_sdk.raw.post(
        f"/v1/workspaces/{WORKSPACE_ID}/projects/{created.id}/commands",
        json=wire.SubmitProjectCommandRequest(
            command_id=uuid4(),
            room_epoch=accepted.head.room_epoch,
            observed_sequence=accepted.head.collaboration_sequence,
            commands=[
                wire.RenameProjectCommand(
                    kind="rename_project",
                    name="Renamed twice",
                    expected_name="Renamed once",
                ),
                wire.RenameGraphCommand(
                    kind="rename_graph",
                    graph_id="missing",
                    name="Nothing",
                    expected_name="Absent",
                ),
            ],
        ).model_dump(mode="json"),
    )
    after = projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=created.id
    ).data

    assert rejected.status_code == 422
    detail = error_body(rejected).detail
    assert isinstance(detail, str)
    assert "index 1" in detail
    assert after == accepted.head


def test_an_empty_command_batch_is_rejected(builtin_sdk: TestSDK) -> None:
    created = builtin_sdk.projects.create_project(
        workspace_id=WORKSPACE_ID, body=wire.CreateProjectRequest(name="Field notes")
    ).data
    head = builtin_sdk.projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=created.id
    ).data

    empty = builtin_sdk.raw.post(
        f"/v1/workspaces/{WORKSPACE_ID}/projects/{created.id}/commands",
        json={
            "command_id": str(uuid4()),
            "room_epoch": str(head.room_epoch),
            "observed_sequence": head.collaboration_sequence,
            "commands": [],
        },
    )

    assert empty.status_code == 422


def test_command_retry_replays_and_a_reused_id_is_refused(
    builtin_sdk: TestSDK,
) -> None:
    projects = builtin_sdk.projects
    created = builtin_sdk.projects.create_project(
        workspace_id=WORKSPACE_ID, body=wire.CreateProjectRequest(name="One promise")
    ).data
    head = projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=created.id
    ).data
    command_id = uuid4()
    payload = wire.SubmitProjectCommandRequest(
        command_id=command_id,
        room_epoch=head.room_epoch,
        observed_sequence=head.collaboration_sequence,
        commands=[
            wire.RenameProjectCommand(
                kind="rename_project", name="Promised", expected_name="One promise"
            )
        ],
    )

    first = projects.submit_project_commands(
        workspace_id=WORKSPACE_ID, project_id=created.id, body=payload
    ).data
    retry = projects.submit_project_commands(
        workspace_id=WORKSPACE_ID, project_id=created.id, body=payload
    ).data

    assert retry.head == first.head
    assert retry.receipt.outcome == "idempotent_replay"
    assert retry.receipt.deduplicated is True

    mismatch = builtin_sdk.raw.post(
        f"/v1/workspaces/{WORKSPACE_ID}/projects/{created.id}/commands",
        json=wire.SubmitProjectCommandRequest(
            command_id=command_id,
            room_epoch=payload.room_epoch,
            observed_sequence=payload.observed_sequence,
            commands=[
                wire.RenameProjectCommand(
                    kind="rename_project", name="Different", expected_name="One promise"
                )
            ],
        ).model_dump(mode="json"),
    )

    assert mismatch.status_code == 409

    # A whole-document replace carries no compare-and-set of its own, so it is only
    # accepted at the sequence it was read at: a moved head sends the client back to
    # the head rather than replaying its own.
    empty_document: dict[str, object] = {}
    stale = builtin_sdk.raw.post(
        f"/v1/workspaces/{WORKSPACE_ID}/projects/{created.id}/commands",
        json={
            "command_id": str(uuid4()),
            "room_epoch": str(first.head.room_epoch),
            "observed_sequence": 0,
            "commands": [
                {
                    "kind": "in_graph",
                    "graph_id": "main",
                    "command": {"kind": "replace_document", "document": empty_document},
                }
            ],
        },
    )
    current = projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=created.id
    ).data

    assert stale.status_code == 409
    assert current.collaboration_sequence == 1


def test_checkpoint_freezes_the_head_and_restore_writes_it_forward(
    builtin_sdk: TestSDK,
) -> None:
    projects = builtin_sdk.projects
    created = builtin_sdk.projects.create_project(
        workspace_id=WORKSPACE_ID, body=wire.CreateProjectRequest(name="Checkpoints")
    ).data
    original = projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=created.id
    ).data

    moved = projects.submit_project_commands(
        workspace_id=WORKSPACE_ID,
        project_id=created.id,
        body=wire.SubmitProjectCommandRequest(
            command_id=uuid4(),
            room_epoch=original.room_epoch,
            observed_sequence=original.collaboration_sequence,
            commands=[
                wire.RenameProjectCommand(
                    kind="rename_project", name="Drafted", expected_name="Checkpoints"
                ),
                wire.AddGraphCommand(
                    kind="add_graph", graph_id="second", name="Second"
                ),
            ],
        ),
    ).data
    draft = projects.list_projects(workspace_id=WORKSPACE_ID).data.projects[0]

    assert draft.draft_pending is True

    checkpointed = projects.checkpoint_project(
        workspace_id=WORKSPACE_ID,
        project_id=created.id,
        body=wire.CheckpointProjectRequest(
            expected_room_epoch=moved.head.room_epoch,
            expected_sequence=moved.head.collaboration_sequence,
        ),
    ).data
    summary = projects.list_projects(workspace_id=WORKSPACE_ID).data.projects[0]

    assert checkpointed.checkpoint_revision == 2
    assert checkpointed.head.checkpoint_sequence == 1
    assert checkpointed.head.checkpoint_revision == 2
    assert summary.draft_pending is False
    assert summary.revision == 2

    # Checkpointing an already-durable head is idempotent, not a second copy.
    again = projects.checkpoint_project(
        workspace_id=WORKSPACE_ID,
        project_id=created.id,
        body=wire.CheckpointProjectRequest(
            expected_room_epoch=checkpointed.head.room_epoch,
            expected_sequence=checkpointed.head.collaboration_sequence,
        ),
    ).data
    listed = projects.list_project_checkpoints(
        workspace_id=WORKSPACE_ID, project_id=created.id
    ).data.checkpoints
    frozen = projects.get_project_checkpoint(
        workspace_id=WORKSPACE_ID, project_id=created.id, revision=1
    ).data

    assert again.checkpoint_revision == 2
    assert [item.revision for item in listed] == [1, 2]
    assert frozen.name == "Checkpoints"
    assert [graph.id for graph in frozen.document.graphs] == ["main"]
    assert frozen.created_at == listed[0].created_at

    # The way back is a new revision, so nothing that followed is erased.
    restored = projects.restore_project_checkpoint(
        workspace_id=WORKSPACE_ID,
        project_id=created.id,
        revision=1,
        body=wire.CheckpointProjectRequest(
            expected_room_epoch=again.head.room_epoch,
            expected_sequence=again.head.collaboration_sequence,
        ),
    ).data
    current = projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=created.id
    ).data
    history = projects.list_project_checkpoints(
        workspace_id=WORKSPACE_ID, project_id=created.id
    ).data.checkpoints

    assert restored.checkpoint_revision == 3
    assert restored.head.name == "Checkpoints"
    assert [graph.id for graph in restored.head.document.graphs] == ["main"]
    # The room reopens rather than rewinds, so every participant rehydrates.
    assert restored.head.room_epoch != original.room_epoch
    assert restored.head.collaboration_sequence == 0
    assert current.name == "Checkpoints"
    assert [item.revision for item in history] == [1, 2, 3]


def test_restore_refuses_to_discard_an_uncheckpointed_draft(
    builtin_sdk: TestSDK,
) -> None:
    projects = builtin_sdk.projects
    created = builtin_sdk.projects.create_project(
        workspace_id=WORKSPACE_ID, body=wire.CreateProjectRequest(name="Live draft")
    ).data
    head = projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=created.id
    ).data
    draft = projects.submit_project_commands(
        workspace_id=WORKSPACE_ID,
        project_id=created.id,
        body=wire.SubmitProjectCommandRequest(
            command_id=uuid4(),
            room_epoch=head.room_epoch,
            observed_sequence=head.collaboration_sequence,
            commands=[
                wire.RenameProjectCommand(
                    kind="rename_project",
                    name="Unsaved work",
                    expected_name="Live draft",
                )
            ],
        ),
    ).data

    refused = builtin_sdk.raw.post(
        f"/v1/workspaces/{WORKSPACE_ID}/projects/{created.id}/checkpoints/1/restore",
        json=wire.CheckpointProjectRequest(
            expected_room_epoch=draft.head.room_epoch,
            expected_sequence=draft.head.collaboration_sequence,
        ).model_dump(mode="json"),
    )
    current = projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=created.id
    ).data

    assert refused.status_code == 409
    detail = error_body(refused).detail
    assert isinstance(detail, str)
    assert "uncheckpointed" in detail.lower()
    assert current.name == "Unsaved work"


def test_missing_checkpoints_and_projects_are_not_found(builtin_sdk: TestSDK) -> None:
    created = builtin_sdk.projects.create_project(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateProjectRequest(name="Unknown revisions"),
    ).data
    path = f"/v1/workspaces/{WORKSPACE_ID}/projects/{created.id}/checkpoints"
    missing = f"/v1/workspaces/{WORKSPACE_ID}/projects/{uuid4()}/checkpoints"

    revision = builtin_sdk.raw.get(f"{path}/2")
    detail = builtin_sdk.raw.get(f"{missing}/1")
    listing = builtin_sdk.raw.get(missing)
    restore = builtin_sdk.raw.post(
        f"{path}/7/restore",
        json=wire.CheckpointProjectRequest(
            expected_room_epoch=uuid4(), expected_sequence=0
        ).model_dump(mode="json"),
    )

    assert revision.status_code == 404
    assert detail.status_code == 404
    assert listing.status_code == 404
    assert restore.status_code == 404


def test_checkpoint_rejects_an_unobserved_sequence(builtin_sdk: TestSDK) -> None:
    created = builtin_sdk.projects.create_project(
        workspace_id=WORKSPACE_ID, body=wire.CreateProjectRequest(name="Field notes")
    ).data
    head = builtin_sdk.projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=created.id
    ).data

    refused = builtin_sdk.raw.post(
        f"/v1/workspaces/{WORKSPACE_ID}/projects/{created.id}/checkpoints",
        json=wire.CheckpointProjectRequest(
            expected_room_epoch=head.room_epoch,
            expected_sequence=41,
        ).model_dump(mode="json"),
    )

    assert refused.status_code == 409


def test_copy_takes_the_head_the_caller_read(builtin_sdk: TestSDK) -> None:
    projects = builtin_sdk.projects
    source = builtin_sdk.projects.create_project(
        workspace_id=WORKSPACE_ID, body=wire.CreateProjectRequest(name="Copy source")
    ).data
    head = projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=source.id
    ).data

    copied = projects.copy_exact_head(
        workspace_id=WORKSPACE_ID,
        body=wire.CopyExactHeadRequest(
            source_workspace_id=WORKSPACE_ID,
            source_project_id=source.id,
            project_id=uuid4(),
            expected_room_epoch=head.room_epoch,
            expected_sequence=head.collaboration_sequence,
            command_id=uuid4(),
            name="Copied notes",
        ),
    ).data
    copied_head = projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=copied.id
    ).data

    assert copied.name == "Copied notes"
    assert copied.id != source.id
    assert copied_head.document == head.document
    assert copied_head.collaboration_sequence == 0
    assert copied_head.checkpoint_revision == 1

    stale = builtin_sdk.raw.post(
        f"/v1/workspaces/{WORKSPACE_ID}/projects/copies",
        json=wire.CopyExactHeadRequest(
            source_workspace_id=WORKSPACE_ID,
            source_project_id=source.id,
            project_id=uuid4(),
            expected_room_epoch=head.room_epoch,
            expected_sequence=head.collaboration_sequence + 5,
            command_id=uuid4(),
        ).model_dump(mode="json"),
    )
    listing = projects.list_projects(workspace_id=WORKSPACE_ID)

    assert stale.status_code == 409
    assert {item.id for item in listing.data.projects} == {source.id, copied.id}


def test_renamed_folder_reserves_its_trimmed_name(builtin_sdk: TestSDK) -> None:
    projects = builtin_sdk.projects
    folder = builtin_sdk.projects.create_project_folder(
        workspace_id=WORKSPACE_ID, body=wire.ProjectFolderWriteRequest(name="Research")
    ).data

    renamed = projects.rename_project_folder(
        workspace_id=WORKSPACE_ID,
        folder_id=folder.id,
        body=wire.ProjectFolderWriteRequest(name="  Fieldwork  "),
    ).data
    duplicate = builtin_sdk.raw.post(
        f"/v1/workspaces/{WORKSPACE_ID}/project-folders",
        json={"name": "Fieldwork"},
    )

    assert renamed.name == "Fieldwork"
    assert duplicate.status_code == 409


def test_filing_a_project_and_returning_it_to_the_root(builtin_sdk: TestSDK) -> None:
    projects = builtin_sdk.projects
    created = builtin_sdk.projects.create_project(
        workspace_id=WORKSPACE_ID, body=wire.CreateProjectRequest(name="To file")
    ).data
    folder = builtin_sdk.projects.create_project_folder(
        workspace_id=WORKSPACE_ID, body=wire.ProjectFolderWriteRequest(name="Research")
    ).data

    filed = projects.assign_project_folder(
        workspace_id=WORKSPACE_ID,
        project_id=created.id,
        body=wire.AssignProjectFolderRequest(folder_id=folder.id),
    ).data
    row = projects.list_accessible_projects().data.projects[0]

    assert filed.folder_id == folder.id
    assert row.folder is not None and row.folder.id == folder.id
    assert row.location.id == WORKSPACE_ID
    assert row.name == "To file"
    assert row.archived is False

    unfiled = projects.assign_project_folder(
        workspace_id=WORKSPACE_ID,
        project_id=created.id,
        body=wire.AssignProjectFolderRequest(folder_id=None),
    ).data
    returned = projects.list_accessible_projects().data.projects[0]

    assert unfiled.folder_id is None
    assert returned.folder is None


def test_unknown_folder_cannot_be_assigned_renamed_or_deleted(
    builtin_sdk: TestSDK,
) -> None:
    project = builtin_sdk.projects.create_project(
        workspace_id=WORKSPACE_ID, body=wire.CreateProjectRequest(name="Field notes")
    ).data
    missing = uuid4()
    path = f"/v1/workspaces/{WORKSPACE_ID}/project-folders/{missing}"

    assignment = builtin_sdk.raw.put(
        f"/v1/workspaces/{WORKSPACE_ID}/projects/{project.id}/folder",
        json={"folder_id": str(missing)},
    )
    rename = builtin_sdk.raw.patch(path, json={"name": "x"})
    deletion = builtin_sdk.raw.delete(path)

    assert assignment.status_code == 404
    assert rename.status_code == 404
    assert deletion.status_code == 404


def test_archive_and_restore_are_visible_in_the_browser(builtin_sdk: TestSDK) -> None:
    projects = builtin_sdk.projects
    created = builtin_sdk.projects.create_project(
        workspace_id=WORKSPACE_ID, body=wire.CreateProjectRequest(name="Field notes")
    ).data

    archived = projects.archive_project(
        workspace_id=WORKSPACE_ID, project_id=created.id
    )
    before_restore = projects.list_accessible_projects().data.projects[0]
    restored = projects.restore_project(
        workspace_id=WORKSPACE_ID, project_id=created.id
    )
    after_restore = projects.list_accessible_projects().data.projects[0]

    assert archived.data.archived is True
    assert before_restore.archived is True
    assert restored.data.archived is False
    assert after_restore.archived is False


def test_star_and_unstar_are_visible_in_the_browser(builtin_sdk: TestSDK) -> None:
    projects = builtin_sdk.projects
    created = builtin_sdk.projects.create_project(
        workspace_id=WORKSPACE_ID, body=wire.CreateProjectRequest(name="Field notes")
    ).data

    starred = projects.star_project(workspace_id=WORKSPACE_ID, project_id=created.id)
    favorite = projects.list_accessible_projects().data.projects[0]
    unstarred = projects.unstar_project(
        workspace_id=WORKSPACE_ID, project_id=created.id
    )
    removed = projects.list_accessible_projects().data.projects[0]

    assert starred.data.starred is True
    assert favorite.starred is True
    assert unstarred.data.starred is False
    assert removed.starred is False


def test_opening_a_project_records_the_time_in_the_browser(
    builtin_sdk: TestSDK,
) -> None:
    projects = builtin_sdk.projects
    created = builtin_sdk.projects.create_project(
        workspace_id=WORKSPACE_ID, body=wire.CreateProjectRequest(name="Field notes")
    ).data

    opened = projects.record_project_open(
        workspace_id=WORKSPACE_ID, project_id=created.id
    )
    row = projects.list_accessible_projects().data.projects[0]

    assert opened.data.last_opened_at is not None
    assert row.last_opened_at == opened.data.last_opened_at


def test_deleting_a_folder_removes_it_from_the_listing(builtin_sdk: TestSDK) -> None:
    projects = builtin_sdk.projects
    folder = builtin_sdk.projects.create_project_folder(
        workspace_id=WORKSPACE_ID, body=wire.ProjectFolderWriteRequest(name="Research")
    ).data
    before = projects.list_project_folders(workspace_id=WORKSPACE_ID)

    deleted = projects.delete_project_folder(
        workspace_id=WORKSPACE_ID, folder_id=folder.id
    )
    after = projects.list_project_folders(workspace_id=WORKSPACE_ID)

    assert before.data.folders[0].id == folder.id
    assert deleted.status_code == 204
    assert after.data.folders == []


def test_delete_removes_the_project_and_refuses_to_lose_unsaved_work(
    builtin_sdk: TestSDK,
) -> None:
    projects = builtin_sdk.projects
    created = builtin_sdk.projects.create_project(
        workspace_id=WORKSPACE_ID, body=wire.CreateProjectRequest(name="Temporary")
    ).data
    head = projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=created.id
    ).data
    draft = projects.submit_project_commands(
        workspace_id=WORKSPACE_ID,
        project_id=created.id,
        body=wire.SubmitProjectCommandRequest(
            command_id=uuid4(),
            room_epoch=head.room_epoch,
            observed_sequence=head.collaboration_sequence,
            commands=[
                wire.RenameProjectCommand(
                    kind="rename_project", name="Unsaved", expected_name="Temporary"
                )
            ],
        ),
    ).data

    path = f"/v1/workspaces/{WORKSPACE_ID}/projects/{created.id}"

    refused = builtin_sdk.raw.delete(path)
    aware = projects.delete_project(
        workspace_id=WORKSPACE_ID,
        project_id=created.id,
        expected_room_epoch=draft.head.room_epoch,
        expected_sequence=draft.head.collaboration_sequence,
    )
    detail = builtin_sdk.raw.get(path)
    head_after_delete = builtin_sdk.raw.get(f"{path}/head")
    listing = projects.list_projects(workspace_id=WORKSPACE_ID)

    assert refused.status_code == 409
    assert aware.status_code == 204
    assert detail.status_code == 404
    assert head_after_delete.status_code == 404
    assert listing.data.projects == []

    trash = projects.list_project_trash(workspace_id=WORKSPACE_ID)

    assert [(row.id, row.name) for row in trash.data.projects] == [
        (created.id, "Unsaved")
    ]

    restored = projects.restore_project_from_trash(
        workspace_id=WORKSPACE_ID, project_id=created.id
    )
    reopened = projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=created.id
    )
    remaining = projects.list_project_trash(workspace_id=WORKSPACE_ID)

    assert restored.status_code == 204
    assert reopened.data == draft.head
    assert remaining.data.projects == []

    repeated = builtin_sdk.raw.post(f"{path}/restore")

    assert repeated.status_code == 404


def test_trash_round_trip_preserves_filing_and_checkpoints(
    builtin_sdk: TestSDK,
) -> None:
    projects = builtin_sdk.projects
    created = projects.create_project(
        workspace_id=WORKSPACE_ID, body=wire.CreateProjectRequest(name="Research")
    ).data
    folder = projects.create_project_folder(
        workspace_id=WORKSPACE_ID, body=wire.ProjectFolderWriteRequest(name="Archive")
    ).data
    projects.assign_project_folder(
        workspace_id=WORKSPACE_ID,
        project_id=created.id,
        body=wire.AssignProjectFolderRequest(folder_id=folder.id),
    )
    projects.star_project(workspace_id=WORKSPACE_ID, project_id=created.id)
    projects.archive_project(workspace_id=WORKSPACE_ID, project_id=created.id)
    before = projects.list_accessible_projects().data
    checkpoint = projects.get_project_checkpoint(
        workspace_id=WORKSPACE_ID, project_id=created.id, revision=1
    ).data

    projects.delete_project(workspace_id=WORKSPACE_ID, project_id=created.id)
    hidden = projects.list_accessible_projects()
    unavailable = builtin_sdk.raw.get(
        f"/v1/workspaces/{WORKSPACE_ID}/projects/{created.id}/checkpoints/1"
    )

    assert hidden.data.projects == []
    assert unavailable.status_code == 404

    projects.restore_project_from_trash(
        workspace_id=WORKSPACE_ID, project_id=created.id
    )
    restored = projects.list_accessible_projects()
    retained = projects.get_project_checkpoint(
        workspace_id=WORKSPACE_ID, project_id=created.id, revision=1
    )

    assert restored.data == before
    assert retained.data == checkpoint


def test_trash_requires_delete_scope(builtin_sdk: TestSDK) -> None:
    override_workspace_pat(builtin_sdk, {WorkspaceCapability.VIEW_PROJECT})
    path = f"/v1/workspaces/{WORKSPACE_ID}/projects"

    listing = builtin_sdk.raw.get(f"{path}/trash")
    restore = builtin_sdk.raw.post(f"{path}/{uuid4()}/restore")

    assert listing.status_code == 403
    assert restore.status_code == 403


def test_delete_requires_the_epoch_and_sequence_together(builtin_sdk: TestSDK) -> None:
    path = f"/v1/workspaces/{WORKSPACE_ID}/projects/{uuid4()}"

    half_a_promise = builtin_sdk.raw.delete(path, params={"expected_sequence": "1"})

    assert half_a_promise.status_code == 422


def test_project_routes_answer_404_for_a_project_that_is_not_there(
    builtin_sdk: TestSDK,
) -> None:
    missing = UUID("00000000-0000-0000-0000-000000000404")

    responses = {
        "get": builtin_sdk.raw.get(f"/v1/workspaces/{WORKSPACE_ID}/projects/{missing}"),
        "delete": builtin_sdk.raw.delete(
            f"/v1/workspaces/{WORKSPACE_ID}/projects/{missing}"
        ),
        "head": builtin_sdk.raw.get(
            f"/v1/workspaces/{WORKSPACE_ID}/projects/{missing}/head"
        ),
        "commands": builtin_sdk.raw.post(
            f"/v1/workspaces/{WORKSPACE_ID}/projects/{missing}/commands",
            json=wire.SubmitProjectCommandRequest(
                command_id=uuid4(),
                room_epoch=uuid4(),
                observed_sequence=0,
                commands=[
                    wire.RenameProjectCommand(
                        kind="rename_project", name="x", expected_name="y"
                    )
                ],
            ).model_dump(mode="json"),
        ),
        "checkpoint": builtin_sdk.raw.post(
            f"/v1/workspaces/{WORKSPACE_ID}/projects/{missing}/checkpoints",
            json=wire.CheckpointProjectRequest(
                expected_room_epoch=uuid4(), expected_sequence=0
            ).model_dump(mode="json"),
        ),
        "checkpoints": builtin_sdk.raw.get(
            f"/v1/workspaces/{WORKSPACE_ID}/projects/{missing}/checkpoints"
        ),
        "checkpoint detail": builtin_sdk.raw.get(
            f"/v1/workspaces/{WORKSPACE_ID}/projects/{missing}/checkpoints/1"
        ),
        "restore": builtin_sdk.raw.post(
            f"/v1/workspaces/{WORKSPACE_ID}/projects/{missing}/checkpoints/1/restore",
            json=wire.CheckpointProjectRequest(
                expected_room_epoch=uuid4(), expected_sequence=0
            ).model_dump(mode="json"),
        ),
        "folder": builtin_sdk.raw.put(
            f"/v1/workspaces/{WORKSPACE_ID}/projects/{missing}/folder",
            json=wire.AssignProjectFolderRequest(folder_id=None).model_dump(
                mode="json"
            ),
        ),
        "archive": builtin_sdk.raw.put(
            f"/v1/workspaces/{WORKSPACE_ID}/projects/{missing}/archive"
        ),
        "unarchive": builtin_sdk.raw.delete(
            f"/v1/workspaces/{WORKSPACE_ID}/projects/{missing}/archive"
        ),
        "star": builtin_sdk.raw.put(
            f"/v1/workspaces/{WORKSPACE_ID}/projects/{missing}/star"
        ),
        "unstar": builtin_sdk.raw.delete(
            f"/v1/workspaces/{WORKSPACE_ID}/projects/{missing}/star"
        ),
        "opened": builtin_sdk.raw.post(
            f"/v1/workspaces/{WORKSPACE_ID}/projects/{missing}/opened"
        ),
        "node secrets": builtin_sdk.raw.get(
            f"/v1/workspaces/{WORKSPACE_ID}/projects/{missing}/node-secrets"
        ),
    }

    for context, response in responses.items():
        assert response.status_code == 404, (
            context,
            response.status_code,
            response.text,
        )
    body = error_body(responses["get"])
    assert body.code == "resource.not_found"
    assert isinstance(body.detail, str)
    assert str(missing) not in body.detail


def test_project_document_round_trips_through_the_head(
    builtin_sdk: TestSDK,
) -> None:
    """The document a batch writes is the document the head and checkpoints carry."""

    projects = builtin_sdk.projects
    created = builtin_sdk.projects.create_project(
        workspace_id=WORKSPACE_ID, body=wire.CreateProjectRequest(name="Document shape")
    ).data
    head = projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=created.id
    ).data
    document = wire.GraphDocument(
        nodes=[
            wire.GraphNode(
                kind="builtin",
                id="source",
                operator_id="text.input",
                operator_version=1,
                config={"text": "draft"},
                position=wire.GraphPoint(x=0, y=0),
            ),
            wire.GraphNode(
                kind="builtin",
                id="target",
                operator_id="text.input",
                operator_version=1,
                config={"text": "draft"},
                position=wire.GraphPoint(x=0, y=0),
            ),
        ]
    )

    accepted = projects.submit_project_commands(
        workspace_id=WORKSPACE_ID,
        project_id=created.id,
        body=wire.SubmitProjectCommandRequest(
            command_id=uuid4(),
            room_epoch=head.room_epoch,
            observed_sequence=head.collaboration_sequence,
            commands=[
                wire.AddGraphCommand(
                    kind="add_graph", graph_id="wide", name="Wide", document=document
                ),
                wire.InGraphCommand(
                    kind="in_graph",
                    graph_id="wide",
                    command=wire.AddNodeCommand(
                        kind="add_node",
                        node=wire.GraphNode(
                            kind="builtin",
                            id="third",
                            operator_id="text.input",
                            operator_version=1,
                            config={"text": "draft"},
                            position=wire.GraphPoint(x=0, y=0),
                        ),
                    ),
                ),
            ],
        ),
    ).data
    projects.checkpoint_project(
        workspace_id=WORKSPACE_ID,
        project_id=created.id,
        body=wire.CheckpointProjectRequest(
            expected_room_epoch=accepted.head.room_epoch,
            expected_sequence=accepted.head.collaboration_sequence,
        ),
    )

    frozen = projects.get_project_checkpoint(
        workspace_id=WORKSPACE_ID, project_id=created.id, revision=2
    ).data
    graph = _graph(frozen.document, "wide")
    assert [node.id for node in graph.document.nodes] == ["source", "target", "third"]
    assert frozen.document == accepted.head.document
    assert [node.config for node in graph.document.nodes] == [{"text": "draft"}] * 3


def test_project_browser_lists_every_workspace_the_user_can_see(
    builtin_sdk: TestSDK,
) -> None:
    projects = builtin_sdk.projects
    created = builtin_sdk.projects.create_project(
        workspace_id=WORKSPACE_ID, body=wire.CreateProjectRequest(name="Browser row")
    ).data
    folder = projects.create_project_folder(
        workspace_id=WORKSPACE_ID, body=wire.ProjectFolderWriteRequest(name="Row")
    ).data
    projects.assign_project_folder(
        workspace_id=WORKSPACE_ID,
        project_id=created.id,
        body=wire.AssignProjectFolderRequest(folder_id=folder.id),
    )
    projects.star_project(workspace_id=WORKSPACE_ID, project_id=created.id)
    projects.record_project_open(workspace_id=WORKSPACE_ID, project_id=created.id)

    browser = projects.list_accessible_projects()
    listing = projects.list_projects(workspace_id=WORKSPACE_ID)

    row = browser.data.projects[0]
    assert row.id == created.id
    assert row.folder is not None and row.folder.name == "Row"
    assert row.starred is True and row.last_opened_at is not None
    assert row.creator is not None
    # The browser must return every field of the workspace summary unchanged.
    summary = listing.response.json()["projects"][0]
    browser_row = browser.response.json()["projects"][0]
    assert {key: browser_row[key] for key in summary} == summary


def _instance_publish_failures(caplog: pytest.LogCaptureFixture) -> list[str]:
    """The logged `project_http_instance_publish_failed` events, in order.

    The route layer logs through a plain module logger, exactly as the room path does, so
    the event name leads the rendered message and the identifiers follow it.
    """

    return [
        record.getMessage()
        for record in caplog.records
        if record.getMessage().startswith("project_http_instance_publish_failed")
    ]


def test_an_accepted_batch_stays_accepted_when_the_instance_recompute_fails(
    builtin_sdk: TestSDK,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """A notification about a change never re-negotiates the change it reports.

    The batch is durable, fanned out, and receipted before the Run service is asked to
    re-derive this Project's instances, so an error raised there cannot rewrite the answer
    to the request that caused it. It is logged rather than swallowed, because a failure no
    operator can see reports itself as success.
    """

    projects = builtin_sdk.projects
    created = builtin_sdk.projects.create_project(
        workspace_id=WORKSPACE_ID, body=wire.CreateProjectRequest(name="Retired module")
    ).data
    before = projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=created.id
    ).data

    caplog.clear()
    caplog.set_level(logging.ERROR)
    accepted = projects.submit_project_commands(
        workspace_id=WORKSPACE_ID,
        project_id=created.id,
        body=wire.SubmitProjectCommandRequest(
            command_id=uuid4(),
            room_epoch=before.room_epoch,
            observed_sequence=before.collaboration_sequence,
            commands=[
                wire.InGraphCommand(
                    kind="in_graph",
                    graph_id="main",
                    command=wire.AddNodeCommand(
                        kind="add_node",
                        node=wire.GraphNode(
                            kind="module",
                            id="legacy",
                            operator_id="module.retired",
                            operator_version=1,
                            position=wire.GraphPoint(x=0, y=0),
                        ),
                    ),
                )
            ],
        ),
    ).data
    after = projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=created.id
    ).data

    assert accepted.receipt.outcome == "accepted"
    # Exactly one batch moved the head: the accepted one, and no rolled-back ghost of it.
    assert after.collaboration_sequence == before.collaboration_sequence + 1
    assert "legacy" in [node.id for node in after.document.graphs[0].document.nodes]
    # A failed recompute is not an epoch reset: nobody is asked to rehydrate.
    assert after.room_epoch == before.room_epoch

    # A second, unrelated batch is answered on its own merits. The first failure was
    # about this Project and still is, so it must not latch onto the next request.
    renamed = projects.submit_project_commands(
        workspace_id=WORKSPACE_ID,
        project_id=created.id,
        body=wire.SubmitProjectCommandRequest(
            command_id=uuid4(),
            room_epoch=after.room_epoch,
            observed_sequence=after.collaboration_sequence,
            commands=[
                wire.RenameProjectCommand(
                    kind="rename_project", name="Renamed", expected_name=after.name
                )
            ],
        ),
    ).data
    final = projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=created.id
    ).data

    assert renamed.receipt.outcome == "accepted"
    assert final.name == "Renamed"
    assert final.collaboration_sequence == after.collaboration_sequence + 1

    # Both recomputes failed for the same reason, and both were reported.
    failures = _instance_publish_failures(caplog)
    assert len(failures) == 2, failures
    assert all(str(created.id) in line for line in failures), failures
    assert all(str(WORKSPACE_ID) in line for line in failures), failures


def test_a_restore_stays_accepted_when_the_instance_recompute_fails(
    builtin_sdk: TestSDK,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """The restore path owes the same contract as the command path.

    The restored document is written forward, its room epoch is reset and its peers are
    told to rehydrate before the Run service is consulted. Answering 422 there would tell
    a caller that nothing happened about a Project whose room is already reopened.
    """

    projects = builtin_sdk.projects
    created = builtin_sdk.projects.create_project(
        workspace_id=WORKSPACE_ID, body=wire.CreateProjectRequest(name="Retired module")
    ).data
    head = projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=created.id
    ).data
    with_legacy = projects.submit_project_commands(
        workspace_id=WORKSPACE_ID,
        project_id=created.id,
        body=wire.SubmitProjectCommandRequest(
            command_id=uuid4(),
            room_epoch=head.room_epoch,
            observed_sequence=head.collaboration_sequence,
            commands=[
                wire.InGraphCommand(
                    kind="in_graph",
                    graph_id="main",
                    command=wire.AddNodeCommand(
                        kind="add_node",
                        node=wire.GraphNode(
                            kind="module",
                            id="legacy",
                            operator_id="module.retired",
                            operator_version=1,
                            position=wire.GraphPoint(x=0, y=0),
                        ),
                    ),
                )
            ],
        ),
    ).data.head
    durable = projects.checkpoint_project(
        workspace_id=WORKSPACE_ID,
        project_id=created.id,
        body=wire.CheckpointProjectRequest(
            expected_room_epoch=with_legacy.room_epoch,
            expected_sequence=with_legacy.collaboration_sequence,
        ),
    ).data
    moved = projects.submit_project_commands(
        workspace_id=WORKSPACE_ID,
        project_id=created.id,
        body=wire.SubmitProjectCommandRequest(
            command_id=uuid4(),
            room_epoch=durable.head.room_epoch,
            observed_sequence=durable.head.collaboration_sequence,
            commands=[
                wire.RenameProjectCommand(
                    kind="rename_project",
                    name="Moved on",
                    expected_name="Retired module",
                )
            ],
        ),
    ).data.head
    later = projects.checkpoint_project(
        workspace_id=WORKSPACE_ID,
        project_id=created.id,
        body=wire.CheckpointProjectRequest(
            expected_room_epoch=moved.room_epoch,
            expected_sequence=moved.collaboration_sequence,
        ),
    ).data
    history = projects.list_project_checkpoints(
        workspace_id=WORKSPACE_ID, project_id=created.id
    ).data.checkpoints

    assert [item.revision for item in history] == [1, 2, 3]

    caplog.clear()
    caplog.set_level(logging.ERROR)
    restored = projects.restore_project_checkpoint(
        workspace_id=WORKSPACE_ID,
        project_id=created.id,
        revision=durable.checkpoint_revision,
        body=wire.CheckpointProjectRequest(
            expected_room_epoch=later.head.room_epoch,
            expected_sequence=later.head.collaboration_sequence,
        ),
    ).data

    updated_history = projects.list_project_checkpoints(
        workspace_id=WORKSPACE_ID, project_id=created.id
    ).data.checkpoints

    # The restore is served: the retained document moved forward under a new revision.
    assert restored.checkpoint_revision == 4
    assert restored.head.name == "Retired module"
    assert [item.revision for item in updated_history] == [1, 2, 3, 4]
    # The document it restored still holds the operator this build cannot describe, so the
    # recompute did fail — and that failure is reported, not answered with.
    assert "legacy" in [
        node.id for node in restored.head.document.graphs[0].document.nodes
    ]
    failures = _instance_publish_failures(caplog)
    assert len(failures) == 1, failures
    assert str(created.id) in failures[0]


def test_http_command_publishes_once_even_when_rederivation_fails(
    builtin_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    from unittest.mock import AsyncMock, Mock

    from fastapi import FastAPI
    from grafy_api.bootstrap.resources import get_resources

    api = TestSDK(builtin_client)
    projects = api.projects
    created = api.projects.create_project(
        workspace_id=WORKSPACE_ID, body=wire.CreateProjectRequest(name="Field notes")
    ).data
    head = projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=created.id
    ).data
    payload = wire.SubmitProjectCommandRequest(
        command_id=uuid4(),
        room_epoch=head.room_epoch,
        observed_sequence=head.collaboration_sequence,
        commands=[
            wire.RenameProjectCommand(
                kind="rename_project", name="Recorded", expected_name=head.name
            )
        ],
    )
    assert isinstance(builtin_client.app, FastAPI)
    resources = get_resources(builtin_client.app)
    publish = AsyncMock(wraps=resources.project_room_hub.publish_accepted)
    note = Mock(wraps=resources.auto_checkpointer.note_head_advanced)
    rederive = AsyncMock(side_effect=RuntimeError("cannot refresh instances"))
    monkeypatch.setattr(resources.project_room_hub, "publish_accepted", publish)
    monkeypatch.setattr(resources.auto_checkpointer, "note_head_advanced", note)
    monkeypatch.setattr(resources.runs, "project_changed", rederive)

    accepted = projects.submit_project_commands(
        workspace_id=WORKSPACE_ID, project_id=created.id, body=payload
    ).data
    current = projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=created.id
    ).data
    replay = projects.submit_project_commands(
        workspace_id=WORKSPACE_ID, project_id=created.id, body=payload
    ).data

    assert current.name == "Recorded"
    assert replay.receipt.outcome == "idempotent_replay"
    assert replay.head == accepted.head
    publish.assert_awaited_once()
    note.assert_called_once()
    rederive.assert_awaited_once_with(workspace_id=WORKSPACE_ID, project_id=created.id)
