"""Joined identity projections keep member reads constant-query and ordered."""

from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from uuid import UUID

import pytest
from grafy_api.shared.display_names import member_display_names
from grafy_core.application.identity import IdentityService
from grafy_core.domain.errors import CapabilityDeniedError
from grafy_core.domain.identity import (
    ActorContext,
    User,
    Workspace,
    WorkspaceKind,
    WorkspaceMembership,
    WorkspaceRole,
)
from grafy_persistence.database import Database
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork
from grafy_testkit.persistence.database import database as _database_fixture
from sqlalchemy import event
from sqlalchemy.engine import Connection
from sqlalchemy.engine.interfaces import DBAPICursor

NOW = datetime(2026, 12, 1, 12, 0, tzinfo=UTC)


database = _database_fixture


def _user(identifier: int, display_name: str) -> User:
    return User(
        id=UUID(int=identifier),
        email=f"user-{identifier}@example.test",
        display_name=display_name,
        created_at=NOW,
        updated_at=NOW,
    )


def _workspace(identifier: int) -> Workspace:
    return Workspace(
        id=UUID(int=identifier),
        slug=f"workspace-{identifier}",
        name=f"Workspace {identifier}",
        kind=WorkspaceKind.SHARED,
        created_at=NOW,
        updated_at=NOW,
    )


async def _seed(
    database: Database,
    *,
    users: list[User],
    workspaces: list[Workspace],
    memberships: list[WorkspaceMembership],
) -> None:
    async with SqlAlchemyUnitOfWork(database.sessions) as uow:
        for user in users:
            await uow.identity.add_user(user)
        for workspace in workspaces:
            await uow.identity.add_workspace(workspace)
        for membership in memberships:
            await uow.identity.add_membership(membership)
        await uow.commit()


class _SelectCounter:
    def __init__(self) -> None:
        self.statements: list[str] = []

    def __call__(
        self,
        _connection: Connection,
        _cursor: DBAPICursor,
        statement: str,
        _parameters: object,
        _context: object,
        _executemany: bool,
    ) -> None:
        if statement.lstrip().upper().startswith("SELECT"):
            self.statements.append(statement)


@contextmanager
def _count_selects(database: Database) -> Iterator[_SelectCounter]:
    counter = _SelectCounter()
    event.listen(database.engine.sync_engine, "before_cursor_execute", counter)
    try:
        yield counter
    finally:
        event.remove(database.engine.sync_engine, "before_cursor_execute", counter)


@pytest.mark.asyncio
async def test_owner_member_list_is_ordered_and_keeps_former_members(
    database: Database,
) -> None:
    owner = _user(0x30, "Owner")
    member = _user(0x10, "Member")
    former = _user(0x20, "Former")
    workspace = _workspace(0x100)
    await _seed(
        database,
        users=[owner, member, former],
        workspaces=[workspace],
        memberships=[
            WorkspaceMembership(
                workspace_id=workspace.id,
                user_id=owner.id,
                role=WorkspaceRole.OWNER,
                revoked_at=None,
                created_at=NOW,
                updated_at=NOW,
            ),
            WorkspaceMembership(
                workspace_id=workspace.id,
                user_id=former.id,
                role=WorkspaceRole.EDITOR,
                revoked_at=NOW,
                created_at=NOW,
                updated_at=NOW,
            ),
            WorkspaceMembership(
                workspace_id=workspace.id,
                user_id=member.id,
                role=WorkspaceRole.EDITOR,
                revoked_at=None,
                created_at=NOW,
                updated_at=NOW,
            ),
        ],
    )
    service = IdentityService(lambda: SqlAlchemyUnitOfWork(database.sessions))

    with _count_selects(database) as queries:
        rows = await service.list_members(
            actor=ActorContext(user_id=owner.id),
            workspace_id=workspace.id,
        )

    assert len(queries.statements) == 3
    assert [user.id for user, _membership in rows] == [
        member.id,
        former.id,
        owner.id,
    ]
    assert rows[1][1].revoked_at == NOW

    with _count_selects(database) as queries:
        async with SqlAlchemyUnitOfWork(database.sessions) as uow:
            visible = await uow.identity.list_members_with_users(
                workspace.id,
                active_only=True,
                user_ids=frozenset({member.id, former.id, UUID(int=0x999)}),
            )

    assert len(queries.statements) == 1
    assert [user.id for user, _membership in visible] == [member.id]

    with pytest.raises(CapabilityDeniedError):
        await service.list_members(
            actor=ActorContext(user_id=member.id),
            workspace_id=workspace.id,
        )


@pytest.mark.asyncio
async def test_workspace_list_is_ordered_and_excludes_revoked_memberships(
    database: Database,
) -> None:
    user = _user(0x10, "Member")
    other = _user(0x20, "Other")
    first = _workspace(0x100)
    revoked = _workspace(0x200)
    last = _workspace(0x300)
    await _seed(
        database,
        users=[user, other],
        workspaces=[last, revoked, first],
        memberships=[
            WorkspaceMembership(
                workspace_id=last.id,
                user_id=user.id,
                role=WorkspaceRole.EDITOR,
                revoked_at=None,
                created_at=NOW,
                updated_at=NOW,
            ),
            WorkspaceMembership(
                workspace_id=revoked.id,
                user_id=user.id,
                role=WorkspaceRole.EDITOR,
                revoked_at=NOW,
                created_at=NOW,
                updated_at=NOW,
            ),
            WorkspaceMembership(
                workspace_id=first.id,
                user_id=user.id,
                role=WorkspaceRole.EDITOR,
                revoked_at=None,
                created_at=NOW,
                updated_at=NOW,
            ),
            WorkspaceMembership(
                workspace_id=revoked.id,
                user_id=other.id,
                role=WorkspaceRole.EDITOR,
                revoked_at=None,
                created_at=NOW,
                updated_at=NOW,
            ),
        ],
    )

    with _count_selects(database) as queries:
        rows = await IdentityService(
            lambda: SqlAlchemyUnitOfWork(database.sessions)
        ).list_workspaces(actor=ActorContext(user_id=user.id))

    assert len(queries.statements) == 2
    assert [workspace.id for workspace, _membership in rows] == [
        first.id,
        last.id,
    ]
    assert all(membership.user_id == user.id for _workspace, membership in rows)


@pytest.mark.asyncio
async def test_public_names_hide_former_members_and_nonmembers_in_one_query(
    database: Database,
) -> None:
    member = _user(0x10, "Ada Lovelace")
    former = _user(0x20, "Gone Away")
    outsider = _user(0x30, "Outsider")
    other = _workspace(0x200)
    workspace = _workspace(0x100)
    await _seed(
        database,
        users=[member, former, outsider],
        workspaces=[workspace, other],
        memberships=[
            WorkspaceMembership(
                workspace_id=other.id,
                user_id=former.id,
                role=WorkspaceRole.EDITOR,
                revoked_at=None,
                created_at=NOW,
                updated_at=NOW,
            ),
            WorkspaceMembership(
                workspace_id=other.id,
                user_id=outsider.id,
                role=WorkspaceRole.EDITOR,
                revoked_at=None,
                created_at=NOW,
                updated_at=NOW,
            ),
            WorkspaceMembership(
                workspace_id=workspace.id,
                user_id=member.id,
                role=WorkspaceRole.EDITOR,
                revoked_at=None,
                created_at=NOW,
                updated_at=NOW,
            ),
            WorkspaceMembership(
                workspace_id=workspace.id,
                user_id=former.id,
                role=WorkspaceRole.EDITOR,
                revoked_at=NOW,
                created_at=NOW,
                updated_at=NOW,
            ),
        ],
    )

    with _count_selects(database) as queries:
        names = await member_display_names(
            lambda: SqlAlchemyUnitOfWork(database.sessions),
            workspace_id=workspace.id,
            user_ids=[outsider.id, former.id, member.id, member.id],
        )

    assert len(queries.statements) == 1
    assert list(names) == sorted([member.id, former.id, outsider.id], key=str)
    assert names == {
        member.id: "Ada Lovelace",
        former.id: None,
        outsider.id: None,
    }
