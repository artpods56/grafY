# Generated from grafY OpenAPI. Regenerate with scripts/generate_sdk.py.
from __future__ import annotations

from collections.abc import Mapping
from uuid import UUID

from grafy_client import wire
from grafy_client._endpoints.base import ApiResponse, BaseEndpoints, segment


class LibraryEndpoints(BaseEndpoints):
    async def create_library_folder(
        self,
        *,
        workspace_id: UUID | str,
        body: wire.CreateLibraryFolderRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.LibraryFolderResponse]:
        return await self._request(
            "create_library_folder",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/library/folders",
            wire.LibraryFolderResponse,
            body=body,
            headers=headers,
        )

    async def delete_library_artifact(
        self,
        *,
        artifact_id: UUID | str,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[None]:
        return await self._request(
            "delete_library_artifact",
            "DELETE",
            f"/v1/workspaces/{segment(workspace_id)}/library/artifacts/{segment(artifact_id)}",
            type(None),
            headers=headers,
        )

    async def delete_library_folder(
        self,
        *,
        folder_id: UUID | str,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[None]:
        return await self._request(
            "delete_library_folder",
            "DELETE",
            f"/v1/workspaces/{segment(workspace_id)}/library/folders/{segment(folder_id)}",
            type(None),
            headers=headers,
        )

    async def list_library_artifacts(
        self,
        *,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.LibraryListResponse]:
        return await self._request(
            "list_library_artifacts",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/library/artifacts",
            wire.LibraryListResponse,
            headers=headers,
        )

    async def list_library_folders(
        self,
        *,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.LibraryFolderListResponse]:
        return await self._request(
            "list_library_folders",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/library/folders",
            wire.LibraryFolderListResponse,
            headers=headers,
        )

    async def move_library_artifacts(
        self,
        *,
        workspace_id: UUID | str,
        body: wire.MoveLibraryArtifactsRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[None]:
        return await self._request(
            "move_library_artifacts",
            "PUT",
            f"/v1/workspaces/{segment(workspace_id)}/library/placements",
            type(None),
            body=body,
            headers=headers,
        )

    async def move_library_folder(
        self,
        *,
        folder_id: UUID | str,
        workspace_id: UUID | str,
        body: wire.MoveLibraryFolderRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.LibraryFolderResponse]:
        return await self._request(
            "move_library_folder",
            "PUT",
            f"/v1/workspaces/{segment(workspace_id)}/library/folders/{segment(folder_id)}/parent",
            wire.LibraryFolderResponse,
            body=body,
            headers=headers,
        )

    async def rename_library_artifact(
        self,
        *,
        artifact_id: UUID | str,
        workspace_id: UUID | str,
        body: wire.RenameLibraryArtifactRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.LibraryItemResponse]:
        return await self._request(
            "rename_library_artifact",
            "PATCH",
            f"/v1/workspaces/{segment(workspace_id)}/library/artifacts/{segment(artifact_id)}",
            wire.LibraryItemResponse,
            body=body,
            headers=headers,
        )

    async def rename_library_folder(
        self,
        *,
        folder_id: UUID | str,
        workspace_id: UUID | str,
        body: wire.RenameLibraryFolderRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.LibraryFolderResponse]:
        return await self._request(
            "rename_library_folder",
            "PATCH",
            f"/v1/workspaces/{segment(workspace_id)}/library/folders/{segment(folder_id)}",
            wire.LibraryFolderResponse,
            body=body,
            headers=headers,
        )

    async def save_library_artifact_from_artifact(
        self,
        *,
        workspace_id: UUID | str,
        body: wire.SaveArtifactRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.LibraryItemResponse]:
        return await self._request(
            "save_library_artifact_from_artifact",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/library/artifacts/from-artifact",
            wire.LibraryItemResponse,
            body=body,
            headers=headers,
        )

    async def save_library_artifact_from_instance(
        self,
        *,
        workspace_id: UUID | str,
        body: wire.SaveInstanceArtifactRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.LibraryItemResponse]:
        return await self._request(
            "save_library_artifact_from_instance",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/library/artifacts/from-instance",
            wire.LibraryItemResponse,
            body=body,
            headers=headers,
        )

    async def save_library_artifact_from_upload(
        self,
        *,
        workspace_id: UUID | str,
        body: wire.SaveUploadedArtifactRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.LibraryItemResponse]:
        return await self._request(
            "save_library_artifact_from_upload",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/library/artifacts/from-upload",
            wire.LibraryItemResponse,
            body=body,
            headers=headers,
        )
