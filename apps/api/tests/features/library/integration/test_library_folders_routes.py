"""HTTP wiring for the Library folder tree and artifact placements.

The panel used to keep this tree in `localStorage`. These tests are what it
promised: folders nest to any depth, a folder never moves inside itself, sibling
names are unique without regard to case, a folder deletes only when empty, and
reading the tree asks a smaller permission than changing it.
"""

from datetime import timedelta
from uuid import UUID, uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient
from grafy_api.shared.auth_dependencies import workspace_actor
from grafy_client import ApiResponse, wire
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


def _create_folder(
    api: TestSDK,
    name: str,
    parent_id: UUID | None = None,
) -> wire.LibraryFolderResponse:
    response = api.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(name=name, parent_id=parent_id),
    )
    assert response.status_code == 201, response.text
    return response.data


def _folder_ids(api: TestSDK) -> set[UUID]:
    response = api.library.list_library_folders(workspace_id=WORKSPACE_ID)
    assert response.status_code == 200, response.text
    return {folder.folder_id for folder in response.data.folders}


def _library_artifact(api: TestSDK, filename: str) -> UUID:
    """Put one real uploaded file into the Library and return its artifact id."""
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


def _library_items(api: TestSDK) -> list[wire.LibraryItemResponse]:
    response = api.library.list_library_artifacts(workspace_id=WORKSPACE_ID)
    assert response.status_code == 200, response.text
    assert all("folder_id" in item for item in response.response.json()["items"])
    return response.data.items


def _move_artifacts(
    api: TestSDK,
    artifact_ids: list[UUID],
    folder_id: UUID | None,
) -> ApiResponse[None]:
    response = api.library.move_library_artifacts(
        workspace_id=WORKSPACE_ID,
        body=wire.MoveLibraryArtifactsRequest(
            artifact_ids=artifact_ids, folder_id=folder_id
        ),
    )
    return response


def test_the_tree_is_empty_before_the_user_makes_a_folder(
    builtin_sdk: TestSDK,
) -> None:
    response = builtin_sdk.library.list_library_folders(workspace_id=WORKSPACE_ID)

    assert response.status_code == 200
    assert response.response.json() == {"folders": []}


def test_a_folder_without_a_parent_is_a_root_folder(
    builtin_sdk: TestSDK,
) -> None:
    folder = _create_folder(builtin_sdk, "Fieldwork")

    assert folder.name == "Fieldwork"
    assert folder.parent_id is None
    assert folder.workspace_id == WORKSPACE_ID
    assert folder.created_at.utcoffset() == timedelta(0)


def test_a_named_parent_makes_a_subfolder(builtin_sdk: TestSDK) -> None:
    parent = _create_folder(builtin_sdk, "Fieldwork")

    child = _create_folder(builtin_sdk, "September", parent_id=parent.folder_id)

    assert child.parent_id == parent.folder_id
    assert {parent.folder_id, child.folder_id} == _folder_ids(builtin_sdk)


def test_a_folder_nests_as_deep_as_the_user_keeps_clicking(
    builtin_sdk: TestSDK,
) -> None:
    first = _create_folder(builtin_sdk, "Fieldwork")
    second = _create_folder(builtin_sdk, "September", parent_id=first.folder_id)

    third = _create_folder(builtin_sdk, "Raw photos", parent_id=second.folder_id)

    assert third.parent_id == second.folder_id
    assert len(_folder_ids(builtin_sdk)) == 3


def test_a_folder_inside_a_folder_that_does_not_exist_is_not_found(
    builtin_sdk: TestSDK,
) -> None:
    response = builtin_sdk.raw.post(
        f"/v1/workspaces/{WORKSPACE_ID}/library/folders",
        json={"name": "Orphan", "parent_id": str(uuid4())},
    )

    assert response.status_code == 404
    assert error_body(response).code == "resource.not_found"


def test_two_root_folders_cannot_share_a_name_whatever_its_case(
    builtin_sdk: TestSDK,
) -> None:
    _create_folder(builtin_sdk, "Fieldwork")

    response = builtin_sdk.raw.post(
        f"/v1/workspaces/{WORKSPACE_ID}/library/folders",
        json={"name": " fieldwork ", "parent_id": None},
    )

    assert response.status_code == 409
    assert error_body(response).code == "library.folder_name_conflict"


def test_the_same_name_in_two_different_parents_is_two_folders(
    builtin_sdk: TestSDK,
) -> None:
    fieldwork = _create_folder(builtin_sdk, "Fieldwork")
    reports = _create_folder(builtin_sdk, "Reports")

    nested = _create_folder(builtin_sdk, "September", parent_id=fieldwork.folder_id)
    other = _create_folder(builtin_sdk, "September", parent_id=reports.folder_id)

    assert nested.folder_id != other.folder_id


def test_renaming_a_folder_keeps_its_place_in_the_tree(
    builtin_sdk: TestSDK,
) -> None:
    parent = _create_folder(builtin_sdk, "Fieldwork")
    child = _create_folder(builtin_sdk, "Sept", parent_id=parent.folder_id)

    response = builtin_sdk.library.rename_library_folder(
        workspace_id=WORKSPACE_ID,
        folder_id=child.folder_id,
        body=wire.RenameLibraryFolderRequest(name="September"),
    )

    assert response.status_code == 200
    renamed = response.data
    assert renamed.name == "September"
    assert renamed.parent_id == parent.folder_id


def test_a_rename_onto_a_siblings_name_is_refused_with_that_name(
    builtin_sdk: TestSDK,
) -> None:
    _create_folder(builtin_sdk, "Fieldwork")
    reports = _create_folder(builtin_sdk, "Reports")

    response = builtin_sdk.raw.patch(
        f"/v1/workspaces/{WORKSPACE_ID}/library/folders/{reports.folder_id}",
        json={"name": "FIELDWORK"},
    )

    assert response.status_code == 409
    assert error_body(response).code == "library.folder_name_conflict"


def test_a_folder_never_moves_inside_itself_or_its_own_descendants(
    builtin_sdk: TestSDK,
) -> None:
    parent = _create_folder(builtin_sdk, "Fieldwork")
    child = _create_folder(builtin_sdk, "September", parent_id=parent.folder_id)
    grandchild = _create_folder(
        builtin_sdk,
        "Raw photos",
        parent_id=child.folder_id,
    )

    inside_itself = builtin_sdk.raw.put(
        f"/v1/workspaces/{WORKSPACE_ID}/library/folders/{parent.folder_id}/parent",
        json={"parent_id": str(parent.folder_id)},
    )
    under_its_own_child = builtin_sdk.raw.put(
        f"/v1/workspaces/{WORKSPACE_ID}/library/folders/{parent.folder_id}/parent",
        json={"parent_id": str(grandchild.folder_id)},
    )

    assert inside_itself.status_code == 422
    assert error_body(inside_itself).code == "library.folder_cycle"
    assert under_its_own_child.status_code == 422
    assert error_body(under_its_own_child).code == "library.folder_cycle"


def test_a_folder_moves_between_parents_and_back_to_the_root(
    builtin_sdk: TestSDK,
) -> None:
    fieldwork = _create_folder(builtin_sdk, "Fieldwork")
    loose = _create_folder(builtin_sdk, "September")

    filed = builtin_sdk.library.move_library_folder(
        workspace_id=WORKSPACE_ID,
        folder_id=loose.folder_id,
        body=wire.MoveLibraryFolderRequest(parent_id=fieldwork.folder_id),
    )
    unfilled = builtin_sdk.library.move_library_folder(
        workspace_id=WORKSPACE_ID,
        folder_id=loose.folder_id,
        body=wire.MoveLibraryFolderRequest(parent_id=None),
    )
    assert filed.status_code == 200
    assert filed.data.parent_id == fieldwork.folder_id
    assert unfilled.status_code == 200
    assert unfilled.data.parent_id is None


def test_moving_into_a_parent_that_already_has_the_name_is_refused(
    builtin_sdk: TestSDK,
) -> None:
    fieldwork = _create_folder(builtin_sdk, "Fieldwork")
    _create_folder(builtin_sdk, "September", parent_id=fieldwork.folder_id)
    reports = _create_folder(builtin_sdk, "Reports")
    other = _create_folder(builtin_sdk, "September", parent_id=reports.folder_id)

    response = builtin_sdk.raw.put(
        f"/v1/workspaces/{WORKSPACE_ID}/library/folders/{other.folder_id}/parent",
        json={"parent_id": str(fieldwork.folder_id)},
    )

    assert response.status_code == 409
    assert error_body(response).code == "library.folder_name_conflict"


def test_an_empty_folder_deletes_and_the_tree_goes_back_to_empty(
    builtin_sdk: TestSDK,
) -> None:
    folder = _create_folder(builtin_sdk, "Fieldwork")

    response = builtin_sdk.library.delete_library_folder(
        workspace_id=WORKSPACE_ID,
        folder_id=folder.folder_id,
    )

    assert response.status_code == 204
    assert response.content == b""
    assert _folder_ids(builtin_sdk) == set()


def test_a_folder_with_a_child_refuses_deletion_and_says_what_is_inside(
    builtin_sdk: TestSDK,
) -> None:
    parent = _create_folder(builtin_sdk, "Fieldwork")
    _create_folder(builtin_sdk, "September", parent_id=parent.folder_id)

    response = builtin_sdk.raw.delete(
        f"/v1/workspaces/{WORKSPACE_ID}/library/folders/{parent.folder_id}"
    )

    assert response.status_code == 409
    assert error_body(response).code == "library.folder_not_empty"


def test_a_folder_holding_an_artifact_refuses_deletion(
    builtin_sdk: TestSDK,
) -> None:
    folder = _create_folder(builtin_sdk, "Fieldwork")
    artifact_id = _library_artifact(builtin_sdk, "measurements.csv")
    assert (
        _move_artifacts(builtin_sdk, [artifact_id], folder.folder_id).status_code == 204
    )

    response = builtin_sdk.raw.delete(
        f"/v1/workspaces/{WORKSPACE_ID}/library/folders/{folder.folder_id}"
    )

    assert response.status_code == 409
    assert error_body(response).code == "library.folder_not_empty"


def test_emptying_a_folder_is_what_lets_it_delete(builtin_sdk: TestSDK) -> None:
    folder = _create_folder(builtin_sdk, "Fieldwork")
    artifact_id = _library_artifact(builtin_sdk, "measurements.csv")
    _ = _move_artifacts(builtin_sdk, [artifact_id], folder.folder_id)

    _ = _move_artifacts(builtin_sdk, [artifact_id], None)
    response = builtin_sdk.library.delete_library_folder(
        workspace_id=WORKSPACE_ID,
        folder_id=folder.folder_id,
    )

    assert response.status_code == 204


def test_a_library_artifact_starts_unfiled_and_remembers_its_folder(
    builtin_sdk: TestSDK,
) -> None:
    folder = _create_folder(builtin_sdk, "Fieldwork")
    artifact_id = _library_artifact(builtin_sdk, "measurements.csv")
    assert _library_items(builtin_sdk)[0].folder_id is None

    moved = _move_artifacts(builtin_sdk, [artifact_id], folder.folder_id)

    assert moved.status_code == 204
    assert moved.content == b""
    assert _library_items(builtin_sdk)[0].folder_id == folder.folder_id


def test_filing_an_artifact_moves_it_rather_than_copying_it(
    builtin_sdk: TestSDK,
) -> None:
    fieldwork = _create_folder(builtin_sdk, "Fieldwork")
    reports = _create_folder(builtin_sdk, "Reports")
    artifact_id = _library_artifact(builtin_sdk, "measurements.csv")

    _ = _move_artifacts(builtin_sdk, [artifact_id], fieldwork.folder_id)
    _ = _move_artifacts(builtin_sdk, [artifact_id], reports.folder_id)

    items = _library_items(builtin_sdk)
    assert len(items) == 1
    assert items[0].folder_id == reports.folder_id


def test_one_drop_files_every_artifact_it_carries(builtin_sdk: TestSDK) -> None:
    folder = _create_folder(builtin_sdk, "Fieldwork")
    first = _library_artifact(builtin_sdk, "first.csv")
    second = _library_artifact(builtin_sdk, "second.csv")

    response = _move_artifacts(builtin_sdk, [first, second], folder.folder_id)

    assert response.status_code == 204
    assert [item.folder_id for item in _library_items(builtin_sdk)] == [
        folder.folder_id,
        folder.folder_id,
    ]


def test_filing_an_artifact_the_workspace_does_not_have_is_not_found(
    builtin_sdk: TestSDK,
) -> None:
    folder = _create_folder(builtin_sdk, "Fieldwork")

    response = builtin_sdk.raw.put(
        f"/v1/workspaces/{WORKSPACE_ID}/library/placements",
        json={
            "artifact_ids": [str(uuid4())],
            "folder_id": str(folder.folder_id),
        },
    )

    assert response.status_code == 404
    assert error_body(response).code == "resource.not_found"


def test_something_that_is_not_in_the_library_is_not_filed_anywhere(
    builtin_sdk: TestSDK,
) -> None:
    folder = _create_folder(builtin_sdk, "Fieldwork")
    uploaded = _upload(builtin_sdk, "not-saved.csv")
    artifact_id = uploaded.artifact_id
    assert artifact_id is not None

    response = builtin_sdk.raw.put(
        f"/v1/workspaces/{WORKSPACE_ID}/library/placements",
        json={"artifact_ids": [str(artifact_id)], "folder_id": str(folder.folder_id)},
    )

    assert response.status_code == 404
    assert _folder_ids(builtin_sdk) == {folder.folder_id}


def test_filing_into_a_folder_that_does_not_exist_is_not_found(
    builtin_sdk: TestSDK,
) -> None:
    artifact_id = _library_artifact(builtin_sdk, "measurements.csv")

    response = builtin_sdk.raw.put(
        f"/v1/workspaces/{WORKSPACE_ID}/library/placements",
        json={"artifact_ids": [str(artifact_id)], "folder_id": str(uuid4())},
    )

    assert response.status_code == 404
    assert _library_items(builtin_sdk)[0].folder_id is None


def test_a_placement_request_must_name_at_least_one_artifact(
    builtin_sdk: TestSDK,
) -> None:
    folder = _create_folder(builtin_sdk, "Fieldwork")

    response = builtin_sdk.raw.put(
        f"/v1/workspaces/{WORKSPACE_ID}/library/placements",
        json={"artifact_ids": [], "folder_id": str(folder.folder_id)},
    )

    assert response.status_code == 422


def test_folder_routes_answer_the_shape_the_panel_reads(
    builtin_sdk: TestSDK,
) -> None:
    created = builtin_sdk.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(name="Fieldwork", parent_id=None),
    )
    assert created.status_code == 201
    assert created.response.json()["created_at"].endswith("Z")

    listed_response = builtin_sdk.library.list_library_folders(
        workspace_id=WORKSPACE_ID
    )
    assert listed_response.status_code == 200, listed_response.text
    listed = listed_response.data.folders[0]

    assert set(listed_response.response.json()["folders"][0]) == {
        "folder_id",
        "workspace_id",
        "parent_id",
        "name",
        "created_at",
        "updated_at",
    }
    assert listed.folder_id == created.data.folder_id


def test_unknown_folder_is_not_found_on_every_write(
    builtin_sdk: TestSDK,
) -> None:
    missing = str(uuid4())

    renamed = builtin_sdk.raw.patch(
        f"/v1/workspaces/{WORKSPACE_ID}/library/folders/{missing}",
        json={"name": "Anything"},
    )
    moved = builtin_sdk.raw.put(
        f"/v1/workspaces/{WORKSPACE_ID}/library/folders/{missing}/parent",
        json={"parent_id": None},
    )
    deleted = builtin_sdk.raw.delete(
        f"/v1/workspaces/{WORKSPACE_ID}/library/folders/{missing}"
    )

    assert [renamed.status_code, moved.status_code, deleted.status_code] == [
        404,
        404,
        404,
    ]


def _acting_with_only(
    client: TestClient,
    capabilities: set[WorkspaceCapability],
) -> None:
    """Send the next requests as a workspace token that grants only these.

    Only the credential is replaced. `require_workspace_capability`, the shared
    user's real owner membership, the refusal, and the 403 envelope are all the
    code under test, and the client belongs to this one test so nothing has to
    be put back afterwards.
    """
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


def test_a_member_without_the_edit_capability_is_refused_every_folder_write(
    builtin_client: TestClient,
) -> None:
    api = sdk(builtin_client)
    fieldwork = _create_folder(api, "Fieldwork")
    reports = _create_folder(api, "Reports")
    artifact_id = _library_artifact(api, "measurements.csv")

    _acting_with_only(builtin_client, {WorkspaceCapability.VIEW_ARTIFACTS})

    assert (
        api.library.list_library_folders(workspace_id=WORKSPACE_ID).status_code == 200
    )
    refusals = {
        "create": api.raw.post(
            f"/v1/workspaces/{WORKSPACE_ID}/library/folders",
            json={"name": "Denied", "parent_id": None},
        ),
        "rename": api.raw.patch(
            f"/v1/workspaces/{WORKSPACE_ID}/library/folders/{fieldwork.folder_id}",
            json={"name": "Denied"},
        ),
        "move": api.raw.put(
            f"/v1/workspaces/{WORKSPACE_ID}/library/folders/{fieldwork.folder_id}/parent",
            json={"parent_id": str(reports.folder_id)},
        ),
        "delete": api.raw.delete(
            f"/v1/workspaces/{WORKSPACE_ID}/library/folders/{fieldwork.folder_id}"
        ),
        "file": api.raw.put(
            f"/v1/workspaces/{WORKSPACE_ID}/library/placements",
            json={
                "artifact_ids": [str(artifact_id)],
                "folder_id": str(reports.folder_id),
            },
        ),
    }

    for route, response in refusals.items():
        assert response.status_code == 403, (route, response.text)
        assert error_body(response).code == "identity.capability_denied", (
            route,
            response.text,
        )
    # The gate answers before the service opens a transaction, so a refused
    # writer leaves the tree and the filing exactly as it found them.
    assert _folder_ids(api) == {fieldwork.folder_id, reports.folder_id}
    assert _library_items(api)[0].folder_id is None


def test_the_folder_listing_is_the_one_route_that_asks_for_the_artifact_read(
    builtin_client: TestClient,
) -> None:
    api = sdk(builtin_client)
    fieldwork = _create_folder(api, "Fieldwork")
    artifact_id = _library_artifact(api, "measurements.csv")

    _acting_with_only(builtin_client, {WorkspaceCapability.EDIT_PROJECT})

    refused = api.raw.get(f"/v1/workspaces/{WORKSPACE_ID}/library/folders")

    assert refused.status_code == 403
    assert error_body(refused).code == "identity.capability_denied"
    # A caller who can edit answers every other route, so the refusal above names
    # the read capability rather than a block on the folder surface as a whole.
    created = api.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(name="Reports", parent_id=None),
    )
    assert created.status_code == 201, created.text
    folder_id = created.data.folder_id
    renamed = api.library.rename_library_folder(
        workspace_id=WORKSPACE_ID,
        folder_id=folder_id,
        body=wire.RenameLibraryFolderRequest(name="Field report"),
    )
    assert renamed.status_code == 200, renamed.text
    filed = _move_artifacts(api, [artifact_id], fieldwork.folder_id)
    assert filed.status_code == 204, filed.text
    moved = api.library.move_library_folder(
        workspace_id=WORKSPACE_ID,
        folder_id=folder_id,
        body=wire.MoveLibraryFolderRequest(parent_id=fieldwork.folder_id),
    )
    assert moved.status_code == 200, moved.text
    deleted = api.library.delete_library_folder(
        workspace_id=WORKSPACE_ID,
        folder_id=folder_id,
    )
    assert deleted.status_code == 204, deleted.text


def test_a_folder_name_is_accepted_to_the_domain_limit_and_refused_past_it(
    builtin_sdk: TestSDK,
) -> None:
    """The request model and the domain have to agree on where a name stops."""
    longest = builtin_sdk.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(name="x" * 160, parent_id=None),
    )
    too_long = builtin_sdk.raw.post(
        f"/v1/workspaces/{WORKSPACE_ID}/library/folders",
        json={"name": "x" * 161, "parent_id": None},
    )

    assert longest.status_code == 201, longest.text
    assert len(longest.data.name) == 160
    assert too_long.status_code == 422, too_long.text
    assert error_body(too_long).code == "request.validation_failed"
