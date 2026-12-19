"""Reads of Projects and their checkpoints inside one Workspace.

These check no Workspace capability themselves. A Project of another Workspace reads
as missing.
"""

from __future__ import annotations

# Late annotations: this class names an operation ``list``, and inside the class
# body that method would otherwise shadow the builtin in the annotations below it.
from collections.abc import Callable
from uuid import UUID

from grafy_core.domain.errors import NotFoundError
from grafy_core.domain.identity import ActorContext
from grafy_core.domain.projects import Project, ProjectBrowserItem, ProjectCheckpoint
from grafy_core.ports.projects import ProjectUnitOfWorkPort


class ProjectQueries:
    def __init__(self, uow_factory: Callable[[], ProjectUnitOfWorkPort]) -> None:
        self._uow_factory = uow_factory

    async def get(self, *, workspace_id: UUID, project_id: UUID) -> Project:
        """The Project identity row, or ``NotFoundError`` outside its Workspace."""

        async with self._uow_factory() as uow:
            project = await uow.projects.get(workspace_id, project_id)
        if project is None:
            raise NotFoundError("Project", str(project_id))
        return project

    async def list(self, *, workspace_id: UUID) -> list[Project]:
        async with self._uow_factory() as uow:
            return await uow.projects.list(workspace_id)

    async def list_accessible(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID | None = None,
    ) -> list[ProjectBrowserItem]:
        """The browser listing for one user, across Workspaces or inside one.

        Membership is the boundary: the repository returns only Projects in
        Workspaces the user can see, and each item carries its own location.
        """

        async with self._uow_factory() as uow:
            return await uow.projects.list_accessible(
                actor.user_id,
                workspace_id=workspace_id,
            )

    async def get_checkpoint(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        revision: int,
    ) -> ProjectCheckpoint:
        async with self._uow_factory() as uow:
            if await uow.projects.get(workspace_id, project_id) is None:
                raise NotFoundError("Project", str(project_id))
            checkpoint = await uow.projects.get_checkpoint(
                workspace_id,
                project_id,
                revision,
            )
        if checkpoint is None:
            raise NotFoundError("Project checkpoint", f"{project_id}@{revision}")
        return checkpoint

    async def list_checkpoints(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
    ) -> list[ProjectCheckpoint]:
        async with self._uow_factory() as uow:
            if await uow.projects.get(workspace_id, project_id) is None:
                raise NotFoundError("Project", str(project_id))
            return await uow.projects.list_checkpoints(
                workspace_id,
                project_id,
            )

    async def titles_referencing_artifact(
        self,
        *,
        workspace_id: UUID,
        artifact_id: UUID,
    ) -> dict[UUID, str]:
        """Map each Project holding ``artifact_id`` to its name.

        The head and every retained checkpoint count as a reference, so restoring
        an old checkpoint cannot bring back a reference to deleted content.
        """

        async with self._uow_factory() as uow:
            return await uow.projects.titles_referencing_artifact(
                workspace_id,
                artifact_id,
            )
