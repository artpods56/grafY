"""HTTP wiring for the Library folder tree and artifact placements.

The panel used to keep this tree in `localStorage`. These tests are what it
promised: folders nest to any depth, a folder never moves inside itself, sibling
names are unique without regard to case, a folder deletes only when empty, and
reading the tree asks a smaller permission than changing it.
"""

from datetime import timedelta
from uuid import uuid4

from grafy_client import wire
from grafy_client.errors import error_body
from grafy_core.domain.identity import (
    WorkspaceCapability,
)
from grafy_testkit.api.app import override_workspace_pat
from grafy_testkit.api.library import save_csv_to_library, upload_csv
from grafy_testkit.api.sdk import TestSDK
from grafy_testkit.identity import WORKSPACE_ID


def test_the_tree_is_empty_before_the_user_makes_a_folder(
    builtin_sdk: TestSDK,
) -> None:
    response = builtin_sdk.library.list_library_folders(workspace_id=WORKSPACE_ID)

    assert response.status_code == 200
    assert response.response.json() == {"folders": []}


def test_a_folder_without_a_parent_is_a_root_folder(
    builtin_sdk: TestSDK,
) -> None:
    folder_response = builtin_sdk.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(name="Fieldwork", parent_id=None),
    )

    assert folder_response.status_code == 201, folder_response.text
    folder = folder_response.data

    assert folder.name == "Fieldwork"
    assert folder.parent_id is None
    assert folder.workspace_id == WORKSPACE_ID
    assert folder.created_at.utcoffset() == timedelta(0)


def test_a_named_parent_makes_a_subfolder(builtin_sdk: TestSDK) -> None:
    parent_response = builtin_sdk.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(name="Fieldwork", parent_id=None),
    )
    assert parent_response.status_code == 201, parent_response.text
    parent = parent_response.data

    child_response = builtin_sdk.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(
            name="September", parent_id=parent.folder_id
        ),
    )

    assert child_response.status_code == 201, child_response.text
    child = child_response.data

    assert child.parent_id == parent.folder_id

    folder_ids_response = builtin_sdk.library.list_library_folders(
        workspace_id=WORKSPACE_ID
    )
    assert folder_ids_response.status_code == 200, folder_ids_response.text
    folder_ids = {folder.folder_id for folder in folder_ids_response.data.folders}

    assert {parent.folder_id, child.folder_id} == folder_ids


def test_a_folder_nests_as_deep_as_the_user_keeps_clicking(
    builtin_sdk: TestSDK,
) -> None:
    first_response = builtin_sdk.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(name="Fieldwork", parent_id=None),
    )
    assert first_response.status_code == 201, first_response.text
    first = first_response.data
    second_response = builtin_sdk.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(
            name="September", parent_id=first.folder_id
        ),
    )
    assert second_response.status_code == 201, second_response.text
    second = second_response.data

    third_response = builtin_sdk.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(
            name="Raw photos", parent_id=second.folder_id
        ),
    )

    assert third_response.status_code == 201, third_response.text
    third = third_response.data

    assert third.parent_id == second.folder_id

    folder_ids_response = builtin_sdk.library.list_library_folders(
        workspace_id=WORKSPACE_ID
    )
    assert folder_ids_response.status_code == 200, folder_ids_response.text
    folder_ids = {folder.folder_id for folder in folder_ids_response.data.folders}

    assert len(folder_ids) == 3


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
    existing_folder_response = builtin_sdk.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(name="Fieldwork", parent_id=None),
    )
    assert existing_folder_response.status_code == 201, existing_folder_response.text

    response = builtin_sdk.raw.post(
        f"/v1/workspaces/{WORKSPACE_ID}/library/folders",
        json={"name": " fieldwork ", "parent_id": None},
    )

    assert response.status_code == 409
    assert error_body(response).code == "library.folder_name_conflict"


def test_the_same_name_in_two_different_parents_is_two_folders(
    builtin_sdk: TestSDK,
) -> None:
    fieldwork_response = builtin_sdk.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(name="Fieldwork", parent_id=None),
    )
    assert fieldwork_response.status_code == 201, fieldwork_response.text
    fieldwork = fieldwork_response.data
    reports_response = builtin_sdk.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(name="Reports", parent_id=None),
    )
    assert reports_response.status_code == 201, reports_response.text
    reports = reports_response.data

    nested_response = builtin_sdk.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(
            name="September", parent_id=fieldwork.folder_id
        ),
    )

    other_response = builtin_sdk.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(
            name="September", parent_id=reports.folder_id
        ),
    )

    assert nested_response.status_code == 201, nested_response.text
    nested = nested_response.data
    assert other_response.status_code == 201, other_response.text
    other = other_response.data

    assert nested.folder_id != other.folder_id


def test_renaming_a_folder_keeps_its_place_in_the_tree(
    builtin_sdk: TestSDK,
) -> None:
    parent_response = builtin_sdk.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(name="Fieldwork", parent_id=None),
    )
    assert parent_response.status_code == 201, parent_response.text
    parent = parent_response.data
    child_response = builtin_sdk.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(name="Sept", parent_id=parent.folder_id),
    )
    assert child_response.status_code == 201, child_response.text
    child = child_response.data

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
    existing_folder_response = builtin_sdk.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(name="Fieldwork", parent_id=None),
    )
    assert existing_folder_response.status_code == 201, existing_folder_response.text
    reports_response = builtin_sdk.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(name="Reports", parent_id=None),
    )
    assert reports_response.status_code == 201, reports_response.text
    reports = reports_response.data

    response = builtin_sdk.raw.patch(
        f"/v1/workspaces/{WORKSPACE_ID}/library/folders/{reports.folder_id}",
        json={"name": "FIELDWORK"},
    )

    assert response.status_code == 409
    assert error_body(response).code == "library.folder_name_conflict"


def test_a_folder_never_moves_inside_itself_or_its_own_descendants(
    builtin_sdk: TestSDK,
) -> None:
    parent_response = builtin_sdk.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(name="Fieldwork", parent_id=None),
    )
    assert parent_response.status_code == 201, parent_response.text
    parent = parent_response.data
    child_response = builtin_sdk.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(
            name="September", parent_id=parent.folder_id
        ),
    )
    assert child_response.status_code == 201, child_response.text
    child = child_response.data
    grandchild_response = builtin_sdk.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(
            name="Raw photos", parent_id=child.folder_id
        ),
    )
    assert grandchild_response.status_code == 201, grandchild_response.text
    grandchild = grandchild_response.data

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
    fieldwork_response = builtin_sdk.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(name="Fieldwork", parent_id=None),
    )
    assert fieldwork_response.status_code == 201, fieldwork_response.text
    fieldwork = fieldwork_response.data
    loose_response = builtin_sdk.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(name="September", parent_id=None),
    )
    assert loose_response.status_code == 201, loose_response.text
    loose = loose_response.data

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
    fieldwork_response = builtin_sdk.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(name="Fieldwork", parent_id=None),
    )
    assert fieldwork_response.status_code == 201, fieldwork_response.text
    fieldwork = fieldwork_response.data
    existing_folder_response = builtin_sdk.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(
            name="September", parent_id=fieldwork.folder_id
        ),
    )
    assert existing_folder_response.status_code == 201, existing_folder_response.text
    reports_response = builtin_sdk.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(name="Reports", parent_id=None),
    )
    assert reports_response.status_code == 201, reports_response.text
    reports = reports_response.data
    other_response = builtin_sdk.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(
            name="September", parent_id=reports.folder_id
        ),
    )
    assert other_response.status_code == 201, other_response.text
    other = other_response.data

    response = builtin_sdk.raw.put(
        f"/v1/workspaces/{WORKSPACE_ID}/library/folders/{other.folder_id}/parent",
        json={"parent_id": str(fieldwork.folder_id)},
    )

    assert response.status_code == 409
    assert error_body(response).code == "library.folder_name_conflict"


def test_an_empty_folder_deletes_and_the_tree_goes_back_to_empty(
    builtin_sdk: TestSDK,
) -> None:
    folder_response = builtin_sdk.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(name="Fieldwork", parent_id=None),
    )
    assert folder_response.status_code == 201, folder_response.text
    folder = folder_response.data

    response = builtin_sdk.library.delete_library_folder(
        workspace_id=WORKSPACE_ID,
        folder_id=folder.folder_id,
    )

    assert response.status_code == 204
    assert response.content == b""

    remaining_folders_response = builtin_sdk.library.list_library_folders(
        workspace_id=WORKSPACE_ID
    )
    assert remaining_folders_response.status_code == 200, (
        remaining_folders_response.text
    )
    remaining_folders = {
        folder.folder_id for folder in remaining_folders_response.data.folders
    }

    assert remaining_folders == set()


def test_a_folder_with_a_child_refuses_deletion_and_says_what_is_inside(
    builtin_sdk: TestSDK,
) -> None:
    parent_response = builtin_sdk.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(name="Fieldwork", parent_id=None),
    )
    assert parent_response.status_code == 201, parent_response.text
    parent = parent_response.data
    existing_folder_response = builtin_sdk.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(
            name="September", parent_id=parent.folder_id
        ),
    )
    assert existing_folder_response.status_code == 201, existing_folder_response.text

    response = builtin_sdk.raw.delete(
        f"/v1/workspaces/{WORKSPACE_ID}/library/folders/{parent.folder_id}"
    )

    assert response.status_code == 409
    assert error_body(response).code == "library.folder_not_empty"


def test_a_folder_holding_an_artifact_refuses_deletion(
    builtin_sdk: TestSDK,
) -> None:
    folder_response = builtin_sdk.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(name="Fieldwork", parent_id=None),
    )
    assert folder_response.status_code == 201, folder_response.text
    folder = folder_response.data
    artifact_id = save_csv_to_library(builtin_sdk, "measurements.csv")

    move = builtin_sdk.library.move_library_artifacts(
        workspace_id=WORKSPACE_ID,
        body=wire.MoveLibraryArtifactsRequest(
            artifact_ids=[artifact_id], folder_id=folder.folder_id
        ),
    )

    assert move.status_code == 204

    response = builtin_sdk.raw.delete(
        f"/v1/workspaces/{WORKSPACE_ID}/library/folders/{folder.folder_id}"
    )

    assert response.status_code == 409
    assert error_body(response).code == "library.folder_not_empty"


def test_emptying_a_folder_is_what_lets_it_delete(builtin_sdk: TestSDK) -> None:
    folder_response = builtin_sdk.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(name="Fieldwork", parent_id=None),
    )
    assert folder_response.status_code == 201, folder_response.text
    folder = folder_response.data
    artifact_id = save_csv_to_library(builtin_sdk, "measurements.csv")
    builtin_sdk.library.move_library_artifacts(
        workspace_id=WORKSPACE_ID,
        body=wire.MoveLibraryArtifactsRequest(
            artifact_ids=[artifact_id], folder_id=folder.folder_id
        ),
    )

    builtin_sdk.library.move_library_artifacts(
        workspace_id=WORKSPACE_ID,
        body=wire.MoveLibraryArtifactsRequest(
            artifact_ids=[artifact_id], folder_id=None
        ),
    )
    response = builtin_sdk.library.delete_library_folder(
        workspace_id=WORKSPACE_ID,
        folder_id=folder.folder_id,
    )

    assert response.status_code == 204


def test_a_library_artifact_starts_unfiled_and_remembers_its_folder(
    builtin_sdk: TestSDK,
) -> None:
    folder_response = builtin_sdk.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(name="Fieldwork", parent_id=None),
    )
    assert folder_response.status_code == 201, folder_response.text
    folder = folder_response.data
    artifact_id = save_csv_to_library(builtin_sdk, "measurements.csv")

    initial_items_response = builtin_sdk.library.list_library_artifacts(
        workspace_id=WORKSPACE_ID
    )
    assert initial_items_response.status_code == 200, initial_items_response.text
    assert all(
        (
            "folder_id" in item
            for item in initial_items_response.response.json()["items"]
        )
    )
    initial_items = initial_items_response.data.items

    assert initial_items[0].folder_id is None

    moved = builtin_sdk.library.move_library_artifacts(
        workspace_id=WORKSPACE_ID,
        body=wire.MoveLibraryArtifactsRequest(
            artifact_ids=[artifact_id], folder_id=folder.folder_id
        ),
    )

    assert moved.status_code == 204
    assert moved.content == b""

    filed_items_response = builtin_sdk.library.list_library_artifacts(
        workspace_id=WORKSPACE_ID
    )
    assert filed_items_response.status_code == 200, filed_items_response.text
    assert all(
        ("folder_id" in item for item in filed_items_response.response.json()["items"])
    )
    filed_items = filed_items_response.data.items

    assert filed_items[0].folder_id == folder.folder_id


def test_filing_an_artifact_moves_it_rather_than_copying_it(
    builtin_sdk: TestSDK,
) -> None:
    fieldwork_response = builtin_sdk.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(name="Fieldwork", parent_id=None),
    )
    assert fieldwork_response.status_code == 201, fieldwork_response.text
    fieldwork = fieldwork_response.data
    reports_response = builtin_sdk.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(name="Reports", parent_id=None),
    )
    assert reports_response.status_code == 201, reports_response.text
    reports = reports_response.data
    artifact_id = save_csv_to_library(builtin_sdk, "measurements.csv")

    builtin_sdk.library.move_library_artifacts(
        workspace_id=WORKSPACE_ID,
        body=wire.MoveLibraryArtifactsRequest(
            artifact_ids=[artifact_id], folder_id=fieldwork.folder_id
        ),
    )
    builtin_sdk.library.move_library_artifacts(
        workspace_id=WORKSPACE_ID,
        body=wire.MoveLibraryArtifactsRequest(
            artifact_ids=[artifact_id], folder_id=reports.folder_id
        ),
    )

    items_response = builtin_sdk.library.list_library_artifacts(
        workspace_id=WORKSPACE_ID
    )
    assert items_response.status_code == 200, items_response.text
    assert all(
        ("folder_id" in item for item in items_response.response.json()["items"])
    )
    items = items_response.data.items
    assert len(items) == 1
    assert items[0].folder_id == reports.folder_id


def test_one_drop_files_every_artifact_it_carries(builtin_sdk: TestSDK) -> None:
    folder_response = builtin_sdk.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(name="Fieldwork", parent_id=None),
    )
    assert folder_response.status_code == 201, folder_response.text
    folder = folder_response.data
    first = save_csv_to_library(builtin_sdk, "first.csv")
    second = save_csv_to_library(builtin_sdk, "second.csv")

    response = builtin_sdk.library.move_library_artifacts(
        workspace_id=WORKSPACE_ID,
        body=wire.MoveLibraryArtifactsRequest(
            artifact_ids=[first, second], folder_id=folder.folder_id
        ),
    )

    assert response.status_code == 204

    moved_items_response = builtin_sdk.library.list_library_artifacts(
        workspace_id=WORKSPACE_ID
    )
    assert moved_items_response.status_code == 200, moved_items_response.text
    assert all(
        ("folder_id" in item for item in moved_items_response.response.json()["items"])
    )
    moved_items = moved_items_response.data.items

    assert [item.folder_id for item in moved_items] == [
        folder.folder_id,
        folder.folder_id,
    ]


def test_filing_an_artifact_the_workspace_does_not_have_is_not_found(
    builtin_sdk: TestSDK,
) -> None:
    folder_response = builtin_sdk.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(name="Fieldwork", parent_id=None),
    )
    assert folder_response.status_code == 201, folder_response.text
    folder = folder_response.data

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
    folder_response = builtin_sdk.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(name="Fieldwork", parent_id=None),
    )
    assert folder_response.status_code == 201, folder_response.text
    folder = folder_response.data
    uploaded = upload_csv(builtin_sdk, "not-saved.csv")
    artifact_id = uploaded.artifact_id
    assert artifact_id is not None

    response = builtin_sdk.raw.put(
        f"/v1/workspaces/{WORKSPACE_ID}/library/placements",
        json={"artifact_ids": [str(artifact_id)], "folder_id": str(folder.folder_id)},
    )

    assert response.status_code == 404

    remaining_folders_response = builtin_sdk.library.list_library_folders(
        workspace_id=WORKSPACE_ID
    )
    assert remaining_folders_response.status_code == 200, (
        remaining_folders_response.text
    )
    remaining_folders = {
        folder.folder_id for folder in remaining_folders_response.data.folders
    }

    assert remaining_folders == {folder.folder_id}


def test_filing_into_a_folder_that_does_not_exist_is_not_found(
    builtin_sdk: TestSDK,
) -> None:
    artifact_id = save_csv_to_library(builtin_sdk, "measurements.csv")

    response = builtin_sdk.raw.put(
        f"/v1/workspaces/{WORKSPACE_ID}/library/placements",
        json={"artifact_ids": [str(artifact_id)], "folder_id": str(uuid4())},
    )

    assert response.status_code == 404

    items_after_delete_response = builtin_sdk.library.list_library_artifacts(
        workspace_id=WORKSPACE_ID
    )
    assert items_after_delete_response.status_code == 200, (
        items_after_delete_response.text
    )
    assert all(
        (
            "folder_id" in item
            for item in items_after_delete_response.response.json()["items"]
        )
    )
    items_after_delete = items_after_delete_response.data.items

    assert items_after_delete[0].folder_id is None


def test_a_placement_request_must_name_at_least_one_artifact(
    builtin_sdk: TestSDK,
) -> None:
    folder_response = builtin_sdk.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(name="Fieldwork", parent_id=None),
    )
    assert folder_response.status_code == 201, folder_response.text
    folder = folder_response.data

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


def test_a_member_without_the_edit_capability_is_refused_every_folder_write(
    builtin_sdk: TestSDK,
) -> None:
    api = builtin_sdk
    fieldwork_response = api.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(name="Fieldwork", parent_id=None),
    )
    assert fieldwork_response.status_code == 201, fieldwork_response.text
    fieldwork = fieldwork_response.data
    reports_response = api.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(name="Reports", parent_id=None),
    )
    assert reports_response.status_code == 201, reports_response.text
    reports = reports_response.data
    artifact_id = save_csv_to_library(api, "measurements.csv")

    override_workspace_pat(api, {WorkspaceCapability.VIEW_ARTIFACTS})

    listing = api.library.list_library_folders(workspace_id=WORKSPACE_ID)

    assert listing.status_code == 200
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
    remaining_folders_response = api.library.list_library_folders(
        workspace_id=WORKSPACE_ID
    )
    assert remaining_folders_response.status_code == 200, (
        remaining_folders_response.text
    )
    remaining_folders = {
        folder.folder_id for folder in remaining_folders_response.data.folders
    }
    remaining_items_response = api.library.list_library_artifacts(
        workspace_id=WORKSPACE_ID
    )
    assert remaining_items_response.status_code == 200, remaining_items_response.text
    assert all(
        (
            "folder_id" in item
            for item in remaining_items_response.response.json()["items"]
        )
    )
    remaining_items = remaining_items_response.data.items

    assert remaining_folders == {fieldwork.folder_id, reports.folder_id}
    assert remaining_items[0].folder_id is None


def test_the_folder_listing_is_the_one_route_that_asks_for_the_artifact_read(
    builtin_sdk: TestSDK,
) -> None:
    api = builtin_sdk
    fieldwork_response = api.library.create_library_folder(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateLibraryFolderRequest(name="Fieldwork", parent_id=None),
    )
    assert fieldwork_response.status_code == 201, fieldwork_response.text
    fieldwork = fieldwork_response.data
    artifact_id = save_csv_to_library(api, "measurements.csv")

    override_workspace_pat(api, {WorkspaceCapability.EDIT_PROJECT})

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
    filed = api.library.move_library_artifacts(
        workspace_id=WORKSPACE_ID,
        body=wire.MoveLibraryArtifactsRequest(
            artifact_ids=[artifact_id], folder_id=fieldwork.folder_id
        ),
    )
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
