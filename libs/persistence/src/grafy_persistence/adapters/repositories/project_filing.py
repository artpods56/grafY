"""SQL persistence for Project folders, organization, and per-user state."""

from typing import cast
from uuid import UUID

from grafy_core.domain.errors import ProjectFolderNameConflictError
from grafy_core.domain.projects import (
    ProjectFolder,
    ProjectOrganization,
    UserProjectState,
)
from sqlalchemy import (
    ColumnElement,
    RowMapping,
    Table,
    delete,
    insert,
    select,
    update,
)
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from grafy_persistence import schema


class SqlProjectFilingRepository:
    """Filing operations composed into :class:`SqlProjectRepository`."""

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def add_folder(self, folder: ProjectFolder) -> None:
        try:
            await self._session.execute(
                insert(schema.project_folders).values(
                    id=folder.id,
                    workspace_id=folder.workspace_id,
                    name=folder.name,
                    created_at=folder.created_at,
                    updated_at=folder.updated_at,
                )
            )
        except IntegrityError as exc:
            raise ProjectFolderNameConflictError(
                workspace_id=folder.workspace_id,
                name=folder.name,
            ) from exc

    async def get_folder(
        self,
        workspace_id: UUID,
        folder_id: UUID,
    ) -> ProjectFolder | None:
        table = schema.project_folders
        row = (
            (
                await self._session.execute(
                    select(
                        table.c.id,
                        table.c.workspace_id,
                        table.c.name,
                        table.c.created_at,
                        table.c.updated_at,
                    ).where(
                        table.c.workspace_id == workspace_id,
                        table.c.id == folder_id,
                    )
                )
            )
            .mappings()
            .one_or_none()
        )
        return None if row is None else _folder_from_row(row)

    async def get_folder_by_name(
        self,
        workspace_id: UUID,
        name: str,
    ) -> ProjectFolder | None:
        table = schema.project_folders
        row = (
            (
                await self._session.execute(
                    select(
                        table.c.id,
                        table.c.workspace_id,
                        table.c.name,
                        table.c.created_at,
                        table.c.updated_at,
                    ).where(
                        table.c.workspace_id == workspace_id,
                        table.c.name == name,
                    )
                )
            )
            .mappings()
            .one_or_none()
        )
        return None if row is None else _folder_from_row(row)

    async def list_folders(self, workspace_id: UUID) -> list[ProjectFolder]:
        table = schema.project_folders
        rows = (
            (
                await self._session.execute(
                    select(
                        table.c.id,
                        table.c.workspace_id,
                        table.c.name,
                        table.c.created_at,
                        table.c.updated_at,
                    )
                    .where(table.c.workspace_id == workspace_id)
                    .order_by(table.c.name.asc(), table.c.id.asc())
                )
            )
            .mappings()
            .all()
        )
        return [_folder_from_row(row) for row in rows]

    async def save_folder(self, folder: ProjectFolder) -> None:
        try:
            await self._session.execute(
                update(schema.project_folders)
                .where(
                    schema.project_folders.c.workspace_id == folder.workspace_id,
                    schema.project_folders.c.id == folder.id,
                )
                .values(name=folder.name, updated_at=folder.updated_at)
            )
        except IntegrityError as exc:
            raise ProjectFolderNameConflictError(
                workspace_id=folder.workspace_id,
                name=folder.name,
            ) from exc

    async def unfile_projects_in_folder(
        self,
        workspace_id: UUID,
        folder_id: UUID,
    ) -> None:
        from datetime import UTC, datetime

        await self._session.execute(
            update(schema.project_organizations)
            .where(
                schema.project_organizations.c.workspace_id == workspace_id,
                schema.project_organizations.c.folder_id == folder_id,
            )
            .values(folder_id=None, updated_at=datetime.now(UTC))
        )

    async def remove_folder(self, folder: ProjectFolder) -> None:
        await self._session.execute(
            delete(schema.project_folders).where(
                schema.project_folders.c.workspace_id == folder.workspace_id,
                schema.project_folders.c.id == folder.id,
            )
        )

    async def get_organization(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
    ) -> ProjectOrganization | None:
        table = schema.project_organizations
        row = (
            (
                await self._session.execute(
                    select(
                        table.c.workspace_id,
                        table.c.project_id,
                        table.c.folder_id,
                        table.c.archived_at,
                        table.c.updated_at,
                    ).where(
                        table.c.workspace_id == workspace_id,
                        table.c.project_id == project_id,
                    )
                )
            )
            .mappings()
            .one_or_none()
        )
        if row is None:
            return None
        return ProjectOrganization(
            workspace_id=cast(UUID, row["workspace_id"]),
            project_id=cast(UUID, row["project_id"]),
            folder_id=row["folder_id"],
            archived_at=row["archived_at"],
            updated_at=row["updated_at"],
        )

    async def save_organization(self, organization: ProjectOrganization) -> None:
        await _upsert(
            self._session,
            schema.project_organizations,
            conflict_columns=(
                schema.project_organizations.c.workspace_id,
                schema.project_organizations.c.project_id,
            ),
            values={
                "workspace_id": organization.workspace_id,
                "project_id": organization.project_id,
                "folder_id": organization.folder_id,
                "archived_at": organization.archived_at,
                "updated_at": organization.updated_at,
            },
            update_columns=("folder_id", "archived_at", "updated_at"),
        )

    async def get_user_state(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        user_id: UUID,
    ) -> UserProjectState | None:
        table = schema.user_project_states
        row = (
            (
                await self._session.execute(
                    select(
                        table.c.workspace_id,
                        table.c.project_id,
                        table.c.user_id,
                        table.c.starred,
                        table.c.last_opened_at,
                    ).where(
                        table.c.workspace_id == workspace_id,
                        table.c.project_id == project_id,
                        table.c.user_id == user_id,
                    )
                )
            )
            .mappings()
            .one_or_none()
        )
        if row is None:
            return None
        return UserProjectState(
            workspace_id=cast(UUID, row["workspace_id"]),
            project_id=cast(UUID, row["project_id"]),
            user_id=cast(UUID, row["user_id"]),
            starred=bool(row["starred"]),
            last_opened_at=row["last_opened_at"],
        )

    async def save_user_state(self, state: UserProjectState) -> None:
        await _upsert(
            self._session,
            schema.user_project_states,
            conflict_columns=(
                schema.user_project_states.c.workspace_id,
                schema.user_project_states.c.project_id,
                schema.user_project_states.c.user_id,
            ),
            values={
                "workspace_id": state.workspace_id,
                "project_id": state.project_id,
                "user_id": state.user_id,
                "starred": state.starred,
                "last_opened_at": state.last_opened_at,
            },
            update_columns=("starred", "last_opened_at"),
        )


def _folder_from_row(row: RowMapping) -> ProjectFolder:
    return ProjectFolder(
        workspace_id=cast(UUID, row["workspace_id"]),
        name=cast(str, row["name"]),
        id=cast(UUID, row["id"]),
        created_at=row["created_at"],
        updated_at=row["updated_at"],
    )


async def _upsert(
    session: AsyncSession,
    table: Table,
    *,
    conflict_columns: tuple[ColumnElement[object], ...],
    values: dict[str, object],
    update_columns: tuple[str, ...],
) -> None:
    dialect_name = session.get_bind().dialect.name
    if dialect_name == "sqlite":
        from sqlalchemy.dialects.sqlite import insert as dialect_insert
    elif dialect_name == "postgresql":
        from sqlalchemy.dialects.postgresql import insert as dialect_insert
    else:
        raise NotImplementedError(
            f"Project upsert requires SQLite or PostgreSQL; got {dialect_name!r}"
        )
    statement = dialect_insert(table).values(**values)
    await session.execute(
        statement.on_conflict_do_update(
            index_elements=conflict_columns,
            set_={column: statement.excluded[column] for column in update_columns},
        )
    )
