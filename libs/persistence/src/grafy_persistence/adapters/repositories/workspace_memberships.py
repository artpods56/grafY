from uuid import UUID

from grafy_core.domain.identity import (
    User,
    Workspace,
    WorkspaceMembership,
)
from sqlalchemy import (
    ColumnElement,
    func,
    select,
    text,
)
from sqlalchemy.ext.asyncio import AsyncSession

from grafy_persistence import schema


class SqlWorkspaceMemberships:
    """Membership queries and writes share the caller's workspace lock and transaction."""

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def lock(self, condition: ColumnElement[bool]) -> Workspace | None:
        statement = select(Workspace).where(condition)
        if self._session.get_bind().dialect.name == "sqlite":
            if not self._session.in_transaction():
                await self._session.execute(text("BEGIN IMMEDIATE"))
        else:
            statement = statement.with_for_update()
        return await self._session.scalar(statement)

    async def list_memberships_for_user(
        self,
        user_id: UUID,
    ) -> list[WorkspaceMembership]:
        result = await self._session.scalars(
            select(WorkspaceMembership)
            .where(schema.workspace_memberships.c.user_id == user_id)
            .order_by(schema.workspace_memberships.c.workspace_id.asc())
        )
        return list(result)

    async def list_active_workspaces(
        self,
        user_id: UUID,
    ) -> list[tuple[Workspace, WorkspaceMembership]]:
        memberships = schema.workspace_memberships
        workspaces = schema.workspaces
        statement = (
            select(Workspace, WorkspaceMembership)
            .select_from(
                memberships.join(
                    workspaces,
                    memberships.c.workspace_id == workspaces.c.id,
                )
            )
            .where(
                memberships.c.user_id == user_id,
                memberships.c.revoked_at.is_(None),
            )
            .order_by(memberships.c.workspace_id.asc())
        )
        result = await self._session.execute(statement)
        return [(workspace, membership) for workspace, membership in result.all()]

    async def add_membership(self, membership: WorkspaceMembership) -> None:
        await self._session.flush()
        self._session.add(membership)

    async def get_membership(
        self,
        *,
        workspace_id: UUID,
        user_id: UUID,
    ) -> WorkspaceMembership | None:
        return await self._session.get(WorkspaceMembership, (workspace_id, user_id))

    async def list_memberships(self, workspace_id: UUID) -> list[WorkspaceMembership]:
        result = await self._session.scalars(
            select(WorkspaceMembership)
            .where(schema.workspace_memberships.c.workspace_id == workspace_id)
            .order_by(schema.workspace_memberships.c.user_id.asc())
        )
        return list(result)

    async def list_members_with_users(
        self,
        workspace_id: UUID,
        *,
        active_only: bool = False,
        user_ids: frozenset[UUID] | None = None,
    ) -> list[tuple[User, WorkspaceMembership]]:
        users = schema.users
        memberships = schema.workspace_memberships
        statement = (
            select(User, WorkspaceMembership)
            .select_from(
                users.join(
                    memberships,
                    users.c.id == memberships.c.user_id,
                )
            )
            .where(memberships.c.workspace_id == workspace_id)
            .order_by(memberships.c.user_id.asc())
        )
        if active_only:
            statement = statement.where(memberships.c.revoked_at.is_(None))
        if user_ids is not None:
            statement = statement.where(memberships.c.user_id.in_(user_ids))
        result = await self._session.execute(statement)
        return [(user, membership) for user, membership in result.all()]

    async def count_active_owners(self, workspace_id: UUID) -> int:
        count = await self._session.scalar(
            select(func.count())
            .select_from(schema.workspace_memberships)
            .where(
                schema.workspace_memberships.c.workspace_id == workspace_id,
                schema.workspace_memberships.c.role == "owner",
                schema.workspace_memberships.c.revoked_at.is_(None),
            )
        )
        return int(count or 0)
