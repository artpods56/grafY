# Generated from grafY OpenAPI. Regenerate with scripts/generate_sdk.py.
from __future__ import annotations

from collections.abc import Mapping
from uuid import UUID

from grafy_client import wire
from grafy_client._endpoints.base import ApiResponse, BaseEndpoints, segment


class ProjectsEndpoints(BaseEndpoints):
    async def archive_project(
        self,
        *,
        project_id: UUID | str,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.ProjectOrganizationResponse]:
        return await self._request(
            "archive_project",
            "PUT",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/archive",
            wire.ProjectOrganizationResponse,
            headers=headers,
        )

    async def assign_project_folder(
        self,
        *,
        project_id: UUID | str,
        workspace_id: UUID | str,
        body: wire.AssignProjectFolderRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.ProjectOrganizationResponse]:
        return await self._request(
            "assign_project_folder",
            "PUT",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/folder",
            wire.ProjectOrganizationResponse,
            body=body,
            headers=headers,
        )

    async def checkpoint_project(
        self,
        *,
        project_id: UUID | str,
        workspace_id: UUID | str,
        body: wire.CheckpointProjectRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.CheckpointProjectResponse]:
        return await self._request(
            "checkpoint_project",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/checkpoints",
            wire.CheckpointProjectResponse,
            body=body,
            headers=headers,
        )

    async def copy_exact_head(
        self,
        *,
        workspace_id: UUID | str,
        body: wire.CopyExactHeadRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.ProjectResponse]:
        return await self._request(
            "copy_exact_head",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/projects/copies",
            wire.ProjectResponse,
            body=body,
            headers=headers,
        )

    async def create_project(
        self,
        *,
        workspace_id: UUID | str,
        body: wire.CreateProjectRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.ProjectResponse]:
        return await self._request(
            "create_project",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/projects",
            wire.ProjectResponse,
            body=body,
            headers=headers,
        )

    async def create_project_folder(
        self,
        *,
        workspace_id: UUID | str,
        body: wire.ProjectFolderWriteRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.ProjectFolderResponse]:
        return await self._request(
            "create_project_folder",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/project-folders",
            wire.ProjectFolderResponse,
            body=body,
            headers=headers,
        )

    async def delete_project(
        self,
        *,
        project_id: UUID | str,
        workspace_id: UUID | str,
        expected_room_epoch: UUID | str | None = None,
        expected_sequence: int | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[None]:
        return await self._request(
            "delete_project",
            "DELETE",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}",
            type(None),
            params={
                "expected_room_epoch": expected_room_epoch,
                "expected_sequence": expected_sequence,
            },
            headers=headers,
        )

    async def delete_project_folder(
        self,
        *,
        folder_id: UUID | str,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[None]:
        return await self._request(
            "delete_project_folder",
            "DELETE",
            f"/v1/workspaces/{segment(workspace_id)}/project-folders/{segment(folder_id)}",
            type(None),
            headers=headers,
        )

    async def export_project(
        self,
        *,
        project_id: UUID | str,
        workspace_id: UUID | str,
        revision: int | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.ProjectExportResponse]:
        return await self._request(
            "export_project",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/export",
            wire.ProjectExportResponse,
            params={"revision": revision},
            headers=headers,
        )

    async def get_project(
        self,
        *,
        project_id: UUID | str,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.ProjectResponse]:
        return await self._request(
            "get_project",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}",
            wire.ProjectResponse,
            headers=headers,
        )

    async def get_project_checkpoint(
        self,
        *,
        project_id: UUID | str,
        revision: int,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.ProjectCheckpointResponse]:
        return await self._request(
            "get_project_checkpoint",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/checkpoints/{segment(revision)}",
            wire.ProjectCheckpointResponse,
            headers=headers,
        )

    async def get_project_head(
        self,
        *,
        project_id: UUID | str,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.ProjectHeadResponse]:
        return await self._request(
            "get_project_head",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/head",
            wire.ProjectHeadResponse,
            headers=headers,
        )

    async def import_project(
        self,
        *,
        workspace_id: UUID | str,
        body: wire.ImportProjectRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.ImportProjectResponse]:
        return await self._request(
            "import_project",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/projects/import",
            wire.ImportProjectResponse,
            body=body,
            headers=headers,
        )

    async def list_accessible_projects(
        self,
        *,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.ProjectBrowserListResponse]:
        return await self._request(
            "list_accessible_projects",
            "GET",
            "/v1/me/projects",
            wire.ProjectBrowserListResponse,
            headers=headers,
        )

    async def list_output_checks(
        self,
        *,
        project_id: UUID | str,
        workspace_id: UUID | str,
        graph_id: str,
        node_id: str,
        port: str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.OutputCheckListResponse]:
        return await self._request(
            "list_output_checks",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/output-checks",
            wire.OutputCheckListResponse,
            params={"graph_id": graph_id, "node_id": node_id, "port": port},
            headers=headers,
        )

    async def list_project_checkpoints(
        self,
        *,
        project_id: UUID | str,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.ProjectCheckpointListResponse]:
        return await self._request(
            "list_project_checkpoints",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/checkpoints",
            wire.ProjectCheckpointListResponse,
            headers=headers,
        )

    async def list_project_folders(
        self,
        *,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.ProjectFolderListResponse]:
        return await self._request(
            "list_project_folders",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/project-folders",
            wire.ProjectFolderListResponse,
            headers=headers,
        )

    async def list_project_trash(
        self,
        *,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.ProjectListResponse]:
        return await self._request(
            "list_project_trash",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/projects/trash",
            wire.ProjectListResponse,
            headers=headers,
        )

    async def list_projects(
        self,
        *,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.ProjectListResponse]:
        return await self._request(
            "list_projects",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/projects",
            wire.ProjectListResponse,
            headers=headers,
        )

    async def put_output_checks(
        self,
        *,
        project_id: UUID | str,
        workspace_id: UUID | str,
        body: wire.PutOutputChecksRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[None]:
        return await self._request(
            "put_output_checks",
            "PUT",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/output-checks",
            type(None),
            body=body,
            headers=headers,
        )

    async def record_project_open(
        self,
        *,
        project_id: UUID | str,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.UserProjectStateResponse]:
        return await self._request(
            "record_project_open",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/opened",
            wire.UserProjectStateResponse,
            headers=headers,
        )

    async def rename_project_folder(
        self,
        *,
        folder_id: UUID | str,
        workspace_id: UUID | str,
        body: wire.ProjectFolderWriteRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.ProjectFolderResponse]:
        return await self._request(
            "rename_project_folder",
            "PATCH",
            f"/v1/workspaces/{segment(workspace_id)}/project-folders/{segment(folder_id)}",
            wire.ProjectFolderResponse,
            body=body,
            headers=headers,
        )

    async def restore_project(
        self,
        *,
        project_id: UUID | str,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.ProjectOrganizationResponse]:
        return await self._request(
            "restore_project",
            "DELETE",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/archive",
            wire.ProjectOrganizationResponse,
            headers=headers,
        )

    async def restore_project_checkpoint(
        self,
        *,
        project_id: UUID | str,
        revision: int,
        workspace_id: UUID | str,
        body: wire.CheckpointProjectRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.CheckpointProjectResponse]:
        return await self._request(
            "restore_project_checkpoint",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/checkpoints/{segment(revision)}/restore",
            wire.CheckpointProjectResponse,
            body=body,
            headers=headers,
        )

    async def restore_project_from_trash(
        self,
        *,
        project_id: UUID | str,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[None]:
        return await self._request(
            "restore_project_from_trash",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/restore",
            type(None),
            headers=headers,
        )

    async def star_project(
        self,
        *,
        project_id: UUID | str,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.UserProjectStateResponse]:
        return await self._request(
            "star_project",
            "PUT",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/star",
            wire.UserProjectStateResponse,
            headers=headers,
        )

    async def submit_project_commands(
        self,
        *,
        project_id: UUID | str,
        workspace_id: UUID | str,
        body: wire.SubmitProjectCommandRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.SubmitProjectCommandResponse]:
        return await self._request(
            "submit_project_commands",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/commands",
            wire.SubmitProjectCommandResponse,
            body=body,
            headers=headers,
        )

    async def unstar_project(
        self,
        *,
        project_id: UUID | str,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.UserProjectStateResponse]:
        return await self._request(
            "unstar_project",
            "DELETE",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/star",
            wire.UserProjectStateResponse,
            headers=headers,
        )
