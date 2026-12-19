"""Project folders and filing: create, list, rename, delete, file and unfile."""

from collections.abc import Callable
from uuid import UUID

from grafy_core.application.identity.authorization import authorize_workspace
from grafy_core.application.projects._rows import (
    audit_project_change,
    organization_or_new,
    project_or_raise,
)
from grafy_core.domain.errors import NotFoundError, ProjectFolderNameConflictError
from grafy_core.domain.identity import ActorContext, WorkspaceCapability
from grafy_core.domain.projects import ProjectFolder, ProjectOrganization
from grafy_core.ports.projects import ProjectUnitOfWorkPort


class ProjectFolders:
    def __init__(self, uow_factory: Callable[[], ProjectUnitOfWorkPort]) -> None:
        self._uow_factory = uow_factory

    async def create_folder(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        name: str,
    ) -> ProjectFolder:
        folder = ProjectFolder(workspace_id=workspace_id, name=name)
        async with self._uow_factory() as uow:
            await authorize_workspace(
                uow.identity,
                actor=actor,
                workspace_id=workspace_id,
                capability=WorkspaceCapability.EDIT_PROJECT,
            )
            existing = await uow.projects.get_folder_by_name(
                workspace_id,
                folder.name,
            )
            if existing is not None:
                raise ProjectFolderNameConflictError(
                    workspace_id=workspace_id,
                    name=folder.name,
                )
            await uow.projects.add_folder(folder)
            await audit_project_change(
                uow,
                actor=actor,
                workspace_id=workspace_id,
                operation="project.folder.create",
                resource_id=str(folder.id),
            )
            await uow.commit()
        return folder

    async def list_folders(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
    ) -> list[ProjectFolder]:
        async with self._uow_factory() as uow:
            await authorize_workspace(
                uow.identity,
                actor=actor,
                workspace_id=workspace_id,
                capability=WorkspaceCapability.VIEW_PROJECT,
            )
            return await uow.projects.list_folders(workspace_id)

    async def rename_folder(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        folder_id: UUID,
        name: str,
    ) -> ProjectFolder:
        async with self._uow_factory() as uow:
            await authorize_workspace(
                uow.identity,
                actor=actor,
                workspace_id=workspace_id,
                capability=WorkspaceCapability.EDIT_PROJECT,
            )
            folder = await uow.projects.get_folder(workspace_id, folder_id)
            if folder is None:
                raise NotFoundError("Project folder", str(folder_id))
            normalized_name = ProjectFolder(
                workspace_id=workspace_id,
                name=name,
            ).name
            existing = await uow.projects.get_folder_by_name(
                workspace_id,
                normalized_name,
            )
            if existing is not None and existing.id != folder.id:
                raise ProjectFolderNameConflictError(
                    workspace_id=workspace_id,
                    name=normalized_name,
                )
            folder.rename(normalized_name)
            await uow.projects.save_folder(folder)
            await audit_project_change(
                uow,
                actor=actor,
                workspace_id=workspace_id,
                operation="project.folder.rename",
                resource_id=str(folder.id),
            )
            await uow.commit()
        return folder

    async def delete_folder(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        folder_id: UUID,
    ) -> None:
        """Remove a folder. The Projects it held stay, and become Unfiled."""

        async with self._uow_factory() as uow:
            await authorize_workspace(
                uow.identity,
                actor=actor,
                workspace_id=workspace_id,
                capability=WorkspaceCapability.EDIT_PROJECT,
            )
            folder = await uow.projects.get_folder(workspace_id, folder_id)
            if folder is None:
                raise NotFoundError("Project folder", str(folder_id))
            await uow.projects.unfile_projects_in_folder(
                workspace_id,
                folder_id,
            )
            await uow.projects.remove_folder(folder)
            await audit_project_change(
                uow,
                actor=actor,
                workspace_id=workspace_id,
                operation="project.folder.delete",
                resource_id=str(folder.id),
            )
            await uow.commit()

    async def assign_folder(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        project_id: UUID,
        folder_id: UUID | None,
    ) -> ProjectOrganization:
        """File a Project, or unfile it by passing ``folder_id=None``."""

        async with self._uow_factory() as uow:
            await authorize_workspace(
                uow.identity,
                actor=actor,
                workspace_id=workspace_id,
                capability=WorkspaceCapability.EDIT_PROJECT,
            )
            await project_or_raise(uow, workspace_id, project_id)
            if folder_id is not None:
                folder = await uow.projects.get_folder(
                    workspace_id,
                    folder_id,
                )
                if folder is None:
                    raise NotFoundError("Project folder", str(folder_id))
            organization = await organization_or_new(
                uow,
                workspace_id=workspace_id,
                project_id=project_id,
            )
            organization.assign_folder(folder_id)
            await uow.projects.save_organization(organization)
            await audit_project_change(
                uow,
                actor=actor,
                workspace_id=workspace_id,
                operation="project.folder.assign",
                resource_id=str(project_id),
            )
            await uow.commit()
        return organization
