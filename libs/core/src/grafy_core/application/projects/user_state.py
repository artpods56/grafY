"""The acting user's own view of a Project: starred, and when last opened.

This state is private to the user and never grants access, so it is not audited.
"""

from collections.abc import Callable
from uuid import UUID

from grafy_core.application.identity.authorization import authorize_workspace
from grafy_core.application.projects._rows import project_or_raise, user_state_or_new
from grafy_core.domain.identity import ActorContext, WorkspaceCapability
from grafy_core.domain.projects import UserProjectState
from grafy_core.ports.projects import ProjectUnitOfWorkPort


class ProjectUserState:
    def __init__(self, uow_factory: Callable[[], ProjectUnitOfWorkPort]) -> None:
        self._uow_factory = uow_factory

    async def set_starred(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        project_id: UUID,
        starred: bool,
    ) -> UserProjectState:
        """Star or unstar a Project for the acting user only. Never grants access."""

        async with self._uow_factory() as uow:
            await authorize_workspace(
                uow.identity,
                actor=actor,
                workspace_id=workspace_id,
                capability=WorkspaceCapability.VIEW_PROJECT,
            )
            await project_or_raise(uow, workspace_id, project_id)
            state = await user_state_or_new(
                uow,
                workspace_id=workspace_id,
                project_id=project_id,
                user_id=actor.user_id,
            )
            state.set_starred(starred)
            await uow.projects.save_user_state(state)
            await uow.commit()
        return state

    async def record_open(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        project_id: UUID,
    ) -> UserProjectState:
        """Note that the acting user opened this Project, keeping the newest stamp."""

        async with self._uow_factory() as uow:
            await authorize_workspace(
                uow.identity,
                actor=actor,
                workspace_id=workspace_id,
                capability=WorkspaceCapability.VIEW_PROJECT,
            )
            await project_or_raise(uow, workspace_id, project_id)
            state = await user_state_or_new(
                uow,
                workspace_id=workspace_id,
                project_id=project_id,
                user_id=actor.user_id,
            )
            state.record_open()
            await uow.projects.save_user_state(state)
            await uow.commit()
        return state
