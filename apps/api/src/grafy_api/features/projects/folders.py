"""Project folder HTTP handlers."""

from uuid import UUID

from fastapi import APIRouter, status
from fastapi.responses import Response

from grafy_api.features.projects.dependencies import (
    EditProjectAccess,
    ProjectDependency,
    ViewProjectAccess,
)
from grafy_api.features.projects.schemas import (
    ProjectFolderListResponse,
    ProjectFolderResponse,
    ProjectFolderWriteRequest,
)
from grafy_api.shared.audit import audited

folder_router = APIRouter(
    prefix="/workspaces/{workspace_id}/project-folders",
    tags=["project folders"],
)


@folder_router.get("", response_model=ProjectFolderListResponse)
@audited("project.folder.list", resource_type="project_folder")
async def list_project_folders(
    service: ProjectDependency,
    access: ViewProjectAccess,
) -> ProjectFolderListResponse:
    folders = await service.list_folders(
        actor=access.actor,
        workspace_id=access.workspace_id,
    )
    return ProjectFolderListResponse.from_folders(folders)


@folder_router.post(
    "",
    response_model=ProjectFolderResponse,
    status_code=status.HTTP_201_CREATED,
)
@audited("project.folder.create", resource_type="project_folder")
async def create_project_folder(
    request: ProjectFolderWriteRequest,
    service: ProjectDependency,
    access: EditProjectAccess,
) -> ProjectFolderResponse:
    folder = await service.create_folder(
        actor=access.actor,
        workspace_id=access.workspace_id,
        name=request.name,
    )
    return ProjectFolderResponse.from_folder(folder)


@folder_router.patch("/{folder_id}", response_model=ProjectFolderResponse)
@audited(
    "project.folder.rename",
    resource_type="project_folder",
    resource_path_param="folder_id",
)
async def rename_project_folder(
    folder_id: UUID,
    request: ProjectFolderWriteRequest,
    service: ProjectDependency,
    access: EditProjectAccess,
) -> ProjectFolderResponse:
    folder = await service.rename_folder(
        actor=access.actor,
        workspace_id=access.workspace_id,
        folder_id=folder_id,
        name=request.name,
    )
    return ProjectFolderResponse.from_folder(folder)


@folder_router.delete("/{folder_id}", status_code=status.HTTP_204_NO_CONTENT)
@audited(
    "project.folder.delete",
    resource_type="project_folder",
    resource_path_param="folder_id",
)
async def delete_project_folder(
    folder_id: UUID,
    service: ProjectDependency,
    access: EditProjectAccess,
) -> Response:
    await service.delete_folder(
        actor=access.actor,
        workspace_id=access.workspace_id,
        folder_id=folder_id,
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)
