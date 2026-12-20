"""Project folder HTTP handlers."""

from uuid import UUID

from fastapi import APIRouter, HTTPException, status
from fastapi.responses import Response
from grafy_core.domain.errors import ProjectFolderNameConflictError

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

folder_router = APIRouter(
    prefix="/workspaces/{workspace_id}/project-folders",
    tags=["project folders"],
)


@folder_router.get("", response_model=ProjectFolderListResponse)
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
async def create_project_folder(
    request: ProjectFolderWriteRequest,
    service: ProjectDependency,
    access: EditProjectAccess,
) -> ProjectFolderResponse:
    try:
        folder = await service.create_folder(
            actor=access.actor,
            workspace_id=access.workspace_id,
            name=request.name,
        )
    except ProjectFolderNameConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return ProjectFolderResponse.from_folder(folder)


@folder_router.patch("/{folder_id}", response_model=ProjectFolderResponse)
async def rename_project_folder(
    folder_id: UUID,
    request: ProjectFolderWriteRequest,
    service: ProjectDependency,
    access: EditProjectAccess,
) -> ProjectFolderResponse:
    try:
        folder = await service.rename_folder(
            actor=access.actor,
            workspace_id=access.workspace_id,
            folder_id=folder_id,
            name=request.name,
        )
    except ProjectFolderNameConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return ProjectFolderResponse.from_folder(folder)


@folder_router.delete("/{folder_id}", status_code=status.HTTP_204_NO_CONTENT)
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
