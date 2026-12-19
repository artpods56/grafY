"""Project browser, filing, archive, star and open operations (ADR 0020).

A Project is the Workspace-owned object the browser lists and the room opens on.
Everything here is about that object's life outside the document: where it is filed,
whether it is archived, whether the acting user starred it, and when they last opened
it. The document itself, its head and its checkpoints belong to
:mod:`grafy_core.application.collaboration`; this package only reads the Project row
and the organization and per-user-state rows that hang off it.

Every operation is Workspace-scoped: a Project of another Workspace is indistinguishable
from a missing one, and every mutation is authorized against a Workspace capability
before it touches a row. Each mutation has its inverse: create/delete folder, file and
unfile, archive and restore, star and unstar.
"""

from __future__ import annotations

# Late annotations: this service names an operation ``list``, and inside the class
# body that method would otherwise shadow the builtin in the annotations below it.
from collections.abc import Callable
from uuid import UUID

from grafy_core.application.projects.archive import ProjectArchive
from grafy_core.application.projects.folders import ProjectFolders
from grafy_core.application.projects.queries import ProjectQueries
from grafy_core.application.projects.user_state import ProjectUserState
from grafy_core.domain.identity import ActorContext
from grafy_core.domain.projects import (
    Project,
    ProjectBrowserItem,
    ProjectCheckpoint,
    ProjectFolder,
    ProjectOrganization,
    UserProjectState,
)
from grafy_core.ports.projects import ProjectUnitOfWorkPort


class ProjectService:
    """Ownership, filing and per-user view of Projects inside one Workspace.

    Each operation runs in its own unit of work inside the part that owns it.
    """

    def __init__(
        self,
        uow_factory: Callable[[], ProjectUnitOfWorkPort],
    ) -> None:
        self._queries = ProjectQueries(uow_factory)
        self._folders = ProjectFolders(uow_factory)
        self._archive = ProjectArchive(uow_factory)
        self._user_state = ProjectUserState(uow_factory)

    async def get(self, *, workspace_id: UUID, project_id: UUID) -> Project:
        return await self._queries.get(
            workspace_id=workspace_id,
            project_id=project_id,
        )

    async def list(self, *, workspace_id: UUID) -> list[Project]:
        return await self._queries.list(workspace_id=workspace_id)

    async def list_accessible(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID | None = None,
    ) -> list[ProjectBrowserItem]:
        return await self._queries.list_accessible(
            actor=actor,
            workspace_id=workspace_id,
        )

    async def get_checkpoint(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        revision: int,
    ) -> ProjectCheckpoint:
        return await self._queries.get_checkpoint(
            workspace_id=workspace_id,
            project_id=project_id,
            revision=revision,
        )

    async def list_checkpoints(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
    ) -> list[ProjectCheckpoint]:
        return await self._queries.list_checkpoints(
            workspace_id=workspace_id,
            project_id=project_id,
        )

    async def titles_referencing_artifact(
        self,
        *,
        workspace_id: UUID,
        artifact_id: UUID,
    ) -> dict[UUID, str]:
        return await self._queries.titles_referencing_artifact(
            workspace_id=workspace_id,
            artifact_id=artifact_id,
        )

    async def create_folder(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        name: str,
    ) -> ProjectFolder:
        return await self._folders.create_folder(
            actor=actor,
            workspace_id=workspace_id,
            name=name,
        )

    async def list_folders(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
    ) -> list[ProjectFolder]:
        return await self._folders.list_folders(
            actor=actor,
            workspace_id=workspace_id,
        )

    async def rename_folder(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        folder_id: UUID,
        name: str,
    ) -> ProjectFolder:
        return await self._folders.rename_folder(
            actor=actor,
            workspace_id=workspace_id,
            folder_id=folder_id,
            name=name,
        )

    async def delete_folder(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        folder_id: UUID,
    ) -> None:
        await self._folders.delete_folder(
            actor=actor,
            workspace_id=workspace_id,
            folder_id=folder_id,
        )

    async def assign_folder(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        project_id: UUID,
        folder_id: UUID | None,
    ) -> ProjectOrganization:
        return await self._folders.assign_folder(
            actor=actor,
            workspace_id=workspace_id,
            project_id=project_id,
            folder_id=folder_id,
        )

    async def archive(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        project_id: UUID,
    ) -> ProjectOrganization:
        return await self._archive.archive(
            actor=actor,
            workspace_id=workspace_id,
            project_id=project_id,
        )

    async def restore(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        project_id: UUID,
    ) -> ProjectOrganization:
        return await self._archive.restore(
            actor=actor,
            workspace_id=workspace_id,
            project_id=project_id,
        )

    async def set_starred(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        project_id: UUID,
        starred: bool,
    ) -> UserProjectState:
        return await self._user_state.set_starred(
            actor=actor,
            workspace_id=workspace_id,
            project_id=project_id,
            starred=starred,
        )

    async def record_open(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        project_id: UUID,
    ) -> UserProjectState:
        return await self._user_state.record_open(
            actor=actor,
            workspace_id=workspace_id,
            project_id=project_id,
        )
