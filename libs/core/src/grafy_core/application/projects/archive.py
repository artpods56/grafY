"""Archive a Project and restore it from the archive."""

from collections.abc import Callable
from uuid import UUID

from grafy_core.application.identity.authorization import authorize_workspace
from grafy_core.application.projects._rows import (
    audit_project_change,
    organization_or_new,
    project_or_raise,
)
from grafy_core.domain.identity import ActorContext, WorkspaceCapability
from grafy_core.domain.projects import ProjectOrganization
from grafy_core.ports.projects import ProjectUnitOfWorkPort


class ProjectArchive:
    def __init__(self, uow_factory: Callable[[], ProjectUnitOfWorkPort]) -> None:
        self._uow_factory = uow_factory

    async def archive(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        project_id: UUID,
    ) -> ProjectOrganization:
        async with self._uow_factory() as uow:
            await authorize_workspace(
                uow.identity,
                actor=actor,
                workspace_id=workspace_id,
                capability=WorkspaceCapability.EDIT_PROJECT,
            )
            await project_or_raise(uow, workspace_id, project_id)
            organization = await organization_or_new(
                uow,
                workspace_id=workspace_id,
                project_id=project_id,
            )
            organization.archive()
            await uow.projects.save_organization(organization)
            await audit_project_change(
                uow,
                actor=actor,
                workspace_id=workspace_id,
                operation="project.archive",
                resource_id=str(project_id),
            )
            await uow.commit()
        return organization

    async def restore(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        project_id: UUID,
    ) -> ProjectOrganization:
        async with self._uow_factory() as uow:
            await authorize_workspace(
                uow.identity,
                actor=actor,
                workspace_id=workspace_id,
                capability=WorkspaceCapability.EDIT_PROJECT,
            )
            await project_or_raise(uow, workspace_id, project_id)
            organization = await organization_or_new(
                uow,
                workspace_id=workspace_id,
                project_id=project_id,
            )
            organization.restore()
            await uow.projects.save_organization(organization)
            await audit_project_change(
                uow,
                actor=actor,
                workspace_id=workspace_id,
                operation="project.restore",
                resource_id=str(project_id),
            )
            await uow.commit()
        return organization
