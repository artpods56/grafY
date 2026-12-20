"""HTTP wiring for the Library artifact endpoints.

Saving is half of what the Library is; this file also covers taking an artifact
back out, which is the part that can strand a saved graph or the bytes other
artifacts share.
"""

from uuid import UUID, uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient
from grafy_api.shared.auth_dependencies import workspace_actor
from grafy_client import wire
from grafy_client.errors import error_body
from grafy_core.domain.identity import (
    ActorContext,
    WorkspaceCapability,
    WorkspacePatPrincipal,
)
from grafy_testkit.api.sdk import TestSDK, sdk
from grafy_testkit.identity import TEST_USER_ID, WORKSPACE_ID

CSV_BYTES = b"station,salinity\nA,34.2\n"


def _upload(api: TestSDK, filename: str) -> wire.ImageUploadItemResponse:
    reserved = api.uploads.create_upload(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateUploadRequest(
            filename=filename,
            byte_size=len(CSV_BYTES),
            content_type="text/csv",
        ),
    )
    assert reserved.status_code == 201, reserved.text
    target = reserved.data
    sent = api.raw.request(
        target.method,
        target.url,
        content=CSV_BYTES,
        headers=target.headers or None,
    )
    if sent.status_code >= 400:
        raise AssertionError(sent.text)
    completed = api.uploads.complete_upload(
        workspace_id=WORKSPACE_ID,
        upload_id=target.upload_id,
    )
    assert completed.status_code == 200, completed.text
    return completed.data


def _instance_body(**overrides: object) -> dict[str, object]:
    body: dict[str, object] = {
        "project_id": str(uuid4()),
        "graph_id": "main",
        "node_id": "resize-1",
        "result_fingerprint": "a" * 64,
        "output_port": "image",
        "name": "Quarterly report",
    }
    body.update(overrides)
    return body


def test_library_is_empty_before_anything_is_saved(builtin_sdk: TestSDK) -> None:
    response = builtin_sdk.library.list_library_artifacts(workspace_id=WORKSPACE_ID)

    assert response.status_code == 200 and response.data is not None
    assert response.response.json() == {"items": []}


def test_saving_an_unknown_artifact_is_not_found(builtin_sdk: TestSDK) -> None:
    response = builtin_sdk.raw.post(
        f"/v1/workspaces/{WORKSPACE_ID}/library/artifacts/from-upload",
        json={"artifact_id": str(uuid4()), "original_filename": "measurements.csv"},
    )

    assert response.status_code == 404


def test_saving_from_an_unknown_instance_result_is_not_found(
    builtin_sdk: TestSDK,
) -> None:
    response = builtin_sdk.raw.post(
        f"/v1/workspaces/{WORKSPACE_ID}/library/artifacts/from-instance",
        json=_instance_body(),
    )

    assert response.status_code in {400, 404}, response.text


def test_an_instance_save_must_name_a_node(builtin_sdk: TestSDK) -> None:
    response = builtin_sdk.raw.post(
        f"/v1/workspaces/{WORKSPACE_ID}/library/artifacts/from-instance",
        json=_instance_body(node_id=""),
    )

    assert response.status_code == 422


def test_an_instance_save_needs_a_bounded_name_and_a_fingerprint(
    builtin_sdk: TestSDK,
) -> None:
    body = _instance_body()
    del body["name"]

    missing = builtin_sdk.raw.post(
        f"/v1/workspaces/{WORKSPACE_ID}/library/artifacts/from-instance", json=body
    )
    too_long = builtin_sdk.raw.post(
        f"/v1/workspaces/{WORKSPACE_ID}/library/artifacts/from-instance",
        json=_instance_body(name="r" * 161),
    )
    bad_fingerprint = builtin_sdk.raw.post(
        f"/v1/workspaces/{WORKSPACE_ID}/library/artifacts/from-instance",
        json=_instance_body(result_fingerprint="not-a-digest"),
    )

    assert missing.status_code == 422
    assert too_long.status_code == 422
    assert bad_fingerprint.status_code == 422


def _library_artifact(api: TestSDK, filename: str = "measurements.csv") -> UUID:
    """Upload a real file and save it to the Library, returning its artifact id."""

    uploaded = _upload(api, filename)
    artifact_id = uploaded.artifact_id
    assert artifact_id is not None
    saved = api.library.save_library_artifact_from_upload(
        workspace_id=WORKSPACE_ID,
        body=wire.SaveUploadedArtifactRequest(
            artifact_id=artifact_id,
            original_filename=uploaded.filename,
        ),
    )
    assert saved.status_code == 200, saved.text
    return artifact_id


def _library_ids(api: TestSDK) -> set[str]:
    response = api.library.list_library_artifacts(workspace_id=WORKSPACE_ID)
    assert response.status_code == 200 and response.data is not None, response.text
    return {str(item.artifact.artifact_id) for item in response.data.items}


def _project_showing_artifact(
    api: TestSDK,
    *,
    name: str,
    artifact_id: UUID,
) -> wire.ProjectResponse:
    """Open a Project whose only content is a card showing the artifact.

    An artifact card holds the artifact identity so it can present it. Building it
    as a card keeps the test off the Run path.
    """

    created = api.projects.create_project(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateProjectRequest(name=name),
    )
    assert created.status_code == 201 and created.data is not None, created.text
    project = created.data
    head_response = api.projects.get_project_head(
        workspace_id=WORKSPACE_ID,
        project_id=project.id,
    )
    assert head_response.status_code == 200, head_response.text
    head = head_response.data
    presentation = {
        "viewers": [
            {
                "id": "artifact-viewer-card",
                "position": {"x": 0.0, "y": 0.0},
                "artifact_ref": {
                    "artifact_id": str(artifact_id),
                    "artifact_type": "file.csv",
                    "schema_version": 1,
                },
            }
        ]
    }
    submitted = api.projects.submit_project_commands(
        workspace_id=WORKSPACE_ID,
        project_id=project.id,
        body=wire.SubmitProjectCommandRequest.model_validate(
            {
                "command_id": str(uuid4()),
                "room_epoch": str(head.room_epoch),
                "observed_sequence": head.collaboration_sequence,
                "commands": [
                    {
                        "kind": "in_graph",
                        "graph_id": "main",
                        "command": {
                            "kind": "replace_presentation",
                            "presentation": presentation,
                        },
                    }
                ],
            }
        ),
    )
    assert submitted.status_code == 200, submitted.text
    return project


def test_deleting_a_library_artifact_removes_it(builtin_sdk: TestSDK) -> None:
    artifact_id = _library_artifact(builtin_sdk)
    assert str(artifact_id) in _library_ids(builtin_sdk)

    response = builtin_sdk.library.delete_library_artifact(
        workspace_id=WORKSPACE_ID,
        artifact_id=artifact_id,
    )

    assert response.status_code == 204, response.text
    assert response.content == b""
    assert str(artifact_id) not in _library_ids(builtin_sdk)
    # The artifact row is gone, not merely unfiled.
    detail = builtin_sdk.raw.get(
        f"/v1/workspaces/{WORKSPACE_ID}/artifacts/{artifact_id}"
    )
    assert detail.status_code == 404


def test_deleting_an_unknown_library_artifact_is_not_found(
    builtin_sdk: TestSDK,
) -> None:
    response = builtin_sdk.raw.delete(
        f"/v1/workspaces/{WORKSPACE_ID}/library/artifacts/{uuid4()}"
    )

    assert response.status_code == 404
    assert error_body(response).code == "resource.not_found"


def test_deleting_an_artifact_that_was_never_saved_is_not_found(
    builtin_sdk: TestSDK,
) -> None:
    """An artifact only in Files is not the Library's to delete."""

    uploaded = _upload(builtin_sdk, "not-saved.csv")
    artifact_id = uploaded.artifact_id
    assert artifact_id is not None

    response = builtin_sdk.raw.delete(
        f"/v1/workspaces/{WORKSPACE_ID}/library/artifacts/{artifact_id}"
    )

    assert response.status_code == 404
    assert error_body(response).code == "resource.not_found"
    # The artifact itself is untouched and still saves to the Library.
    saved = builtin_sdk.library.save_library_artifact_from_upload(
        workspace_id=WORKSPACE_ID,
        body=wire.SaveUploadedArtifactRequest(
            artifact_id=artifact_id,
            original_filename=uploaded.filename,
        ),
    )
    assert saved.status_code == 200, saved.text


def test_deleting_an_artifact_a_project_shows_is_refused(
    builtin_sdk: TestSDK,
) -> None:
    artifact_id = _library_artifact(builtin_sdk)
    _project_showing_artifact(
        builtin_sdk,
        name="Salinity study",
        artifact_id=artifact_id,
    )

    response = builtin_sdk.raw.delete(
        f"/v1/workspaces/{WORKSPACE_ID}/library/artifacts/{artifact_id}"
    )

    assert response.status_code == 409, response.text
    body = response.json()
    assert body["code"] == "library.artifact_in_use"
    assert "Salinity study" in body["detail"]
    # The refusal is the whole response: the artifact stays where it was.
    assert str(artifact_id) in _library_ids(builtin_sdk)


def test_deleting_an_artifact_after_its_project_is_gone_succeeds(
    builtin_sdk: TestSDK,
) -> None:
    """Unlinking the saved work is the other way to clear the refusal."""

    artifact_id = _library_artifact(builtin_sdk)
    graph = _project_showing_artifact(
        builtin_sdk,
        name="Salinity study",
        artifact_id=artifact_id,
    )

    refused = builtin_sdk.raw.delete(
        f"/v1/workspaces/{WORKSPACE_ID}/library/artifacts/{artifact_id}"
    )
    assert refused.status_code == 409, refused.text
    # A Project with uncheckpointed commands cannot be deleted: checkpoint first.
    head_response = builtin_sdk.projects.get_project_head(
        workspace_id=WORKSPACE_ID,
        project_id=graph.id,
    )
    assert head_response.status_code == 200, head_response.text
    head = head_response.data
    checkpointed = builtin_sdk.projects.checkpoint_project(
        workspace_id=WORKSPACE_ID,
        project_id=graph.id,
        body=wire.CheckpointProjectRequest.model_validate(
            {
                "expected_room_epoch": str(head.room_epoch),
                "expected_sequence": head.collaboration_sequence,
            }
        ),
    )
    assert checkpointed.status_code == 200, checkpointed.text
    deleted_project = builtin_sdk.projects.delete_project(
        workspace_id=WORKSPACE_ID,
        project_id=graph.id,
    )
    assert deleted_project.status_code == 204, deleted_project.text

    deleted = builtin_sdk.library.delete_library_artifact(
        workspace_id=WORKSPACE_ID,
        artifact_id=artifact_id,
    )

    assert deleted.status_code == 204, deleted.text
    assert str(artifact_id) not in _library_ids(builtin_sdk)


def _acting_with_only(
    client: TestClient,
    capabilities: set[WorkspaceCapability],
) -> None:
    """Send the next requests as a workspace token that grants only these."""

    principal = WorkspacePatPrincipal(
        actor=ActorContext(
            user_id=TEST_USER_ID,
            credential_reference="test-workspace-token",
        ),
        workspace_id=WORKSPACE_ID,
        capabilities=frozenset(capabilities),
        token_id=uuid4(),
    )
    assert isinstance(client.app, FastAPI)
    client.app.dependency_overrides[workspace_actor] = lambda: principal


def test_deleting_a_library_artifact_needs_graph_edit_right(
    builtin_client: TestClient,
) -> None:
    """Reading the Library stays a smaller permission than emptying it."""

    api = sdk(builtin_client)
    artifact_id = _library_artifact(api)

    _acting_with_only(builtin_client, {WorkspaceCapability.VIEW_ARTIFACTS})

    refused = api.raw.delete(
        f"/v1/workspaces/{WORKSPACE_ID}/library/artifacts/{artifact_id}"
    )

    assert refused.status_code == 403
    assert error_body(refused).code == "identity.capability_denied"
    assert str(artifact_id) in _library_ids(api)
