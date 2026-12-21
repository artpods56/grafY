"""Project records and append-only checkpoints on the caller’s SQL session."""

from datetime import UTC, datetime
from typing import cast, override
from uuid import UUID

from grafy_core.domain.errors import ConcurrentWriteError
from grafy_core.domain.projects import (
    Project,
    ProjectBrowserItem,
    ProjectCheckpoint,
    ProjectFolder,
    ProjectOrganization,
    UserProjectState,
)
from grafy_core.kernel.project import ProjectDocument
from grafy_core.ports.projects import ProjectRepositoryPort
from sqlalchemy import RowMapping, delete, insert, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from grafy_persistence import schema

from grafy_persistence.adapters.repositories import project_browser
from grafy_persistence.adapters.repositories.project_filing import (
    SqlProjectFilingRepository,
)


def _project_from_row(row: RowMapping) -> Project:
    return Project(
        workspace_id=cast(UUID, row["workspace_id"]),
        name=cast(str, row["name"]),
        created_by_user_id=row["created_by_user_id"],
        id=cast(UUID, row["id"]),
        created_at=row["created_at"],
        updated_at=row["updated_at"],
    )


class SqlProjectRepository(ProjectRepositoryPort):
    def __init__(self, session: AsyncSession) -> None:
        self._session = session
        self._filing = SqlProjectFilingRepository(session)

    @override
    async def add(self, project: Project) -> None:
        await self._session.execute(
            insert(schema.projects).values(
                id=project.id,
                workspace_id=project.workspace_id,
                created_by_user_id=project.created_by_user_id,
                name=project.name,
                created_at=project.created_at,
                updated_at=project.updated_at,
            )
        )

    @override
    async def get(self, workspace_id: UUID, project_id: UUID) -> Project | None:
        table = schema.projects
        row = (
            (
                await self._session.execute(
                    select(
                        table.c.id,
                        table.c.workspace_id,
                        table.c.created_by_user_id,
                        table.c.name,
                        table.c.created_at,
                        table.c.updated_at,
                    ).where(
                        table.c.workspace_id == workspace_id,
                        table.c.id == project_id,
                        table.c.trashed_at.is_(None),
                    )
                )
            )
            .mappings()
            .one_or_none()
        )
        return None if row is None else _project_from_row(row)

    @override
    async def save(self, project: Project) -> None:
        await self._session.execute(
            update(schema.projects)
            .where(
                schema.projects.c.workspace_id == project.workspace_id,
                schema.projects.c.id == project.id,
            )
            .values(name=project.name, updated_at=project.updated_at)
        )

    @override
    async def set_trashed(
        self, workspace_id: UUID, project_id: UUID, *, trashed: bool
    ) -> bool:
        table = schema.projects
        changed = await self._session.scalar(
            update(table)
            .where(
                table.c.workspace_id == workspace_id,
                table.c.id == project_id,
                table.c.trashed_at.is_(None)
                if trashed
                else table.c.trashed_at.is_not(None),
            )
            .values(trashed_at=datetime.now(UTC) if trashed else None)
            .returning(table.c.id)
        )
        return changed is not None

    @override
    async def remove(self, workspace_id: UUID, project: Project) -> None:
        await self._session.execute(
            delete(schema.projects).where(
                schema.projects.c.workspace_id == workspace_id,
                schema.projects.c.id == project.id,
            )
        )

    @override
    async def list(self, workspace_id: UUID) -> list[Project]:
        table = schema.projects
        rows = (
            (
                await self._session.execute(
                    select(
                        table.c.id,
                        table.c.workspace_id,
                        table.c.created_by_user_id,
                        table.c.name,
                        table.c.created_at,
                        table.c.updated_at,
                    )
                    .where(
                        table.c.workspace_id == workspace_id,
                        table.c.trashed_at.is_(None),
                    )
                    .order_by(table.c.updated_at.desc(), table.c.id.asc())
                )
            )
            .mappings()
            .all()
        )
        return [_project_from_row(row) for row in rows]

    @override
    async def list_accessible(
        self,
        user_id: UUID,
        *,
        workspace_id: UUID | None = None,
        trashed: bool = False,
    ) -> list[ProjectBrowserItem]:
        return await project_browser.list_accessible(
            self._session,
            user_id,
            workspace_id=workspace_id,
            trashed=trashed,
        )

    # --- Append-only checkpoints -------------------------------------------------

    @override
    async def add_checkpoint(self, checkpoint: ProjectCheckpoint) -> None:
        try:
            await self._session.execute(
                insert(schema.project_checkpoints).values(
                    workspace_id=checkpoint.workspace_id,
                    project_id=checkpoint.project_id,
                    revision=checkpoint.revision,
                    name=checkpoint.name,
                    document=checkpoint.document,
                    created_at=checkpoint.created_at,
                )
            )
        except IntegrityError as exc:
            # The composite primary key is the append-only guard: a repeated revision
            # is a lost race, never an update of an existing checkpoint.
            raise ConcurrentWriteError(
                f"Project checkpoint already exists: {checkpoint.project_id}"
                f"/r{checkpoint.revision}"
            ) from exc

    @override
    async def get_checkpoint(
        self,
        workspace_id: UUID,
        project_id: UUID,
        revision: int,
    ) -> ProjectCheckpoint | None:
        table = schema.project_checkpoints
        row = (
            (
                await self._session.execute(
                    select(
                        table.c.workspace_id,
                        table.c.project_id,
                        table.c.revision,
                        table.c.name,
                        table.c.document,
                        table.c.created_at,
                    ).where(
                        table.c.workspace_id == workspace_id,
                        table.c.project_id == project_id,
                        table.c.revision == revision,
                    )
                )
            )
            .mappings()
            .one_or_none()
        )
        return None if row is None else _checkpoint_from_row(row)

    @override
    async def list_checkpoints(
        self,
        workspace_id: UUID,
        project_id: UUID,
    ) -> list[ProjectCheckpoint]:
        table = schema.project_checkpoints
        rows = (
            (
                await self._session.execute(
                    select(
                        table.c.workspace_id,
                        table.c.project_id,
                        table.c.revision,
                        table.c.name,
                        table.c.document,
                        table.c.created_at,
                    )
                    .where(
                        table.c.workspace_id == workspace_id,
                        table.c.project_id == project_id,
                    )
                    .order_by(table.c.revision.asc())
                )
            )
            .mappings()
            .all()
        )
        return [_checkpoint_from_row(row) for row in rows]

    # --- Filing: folders ---------------------------------------------------------

    @override
    async def add_folder(self, folder: ProjectFolder) -> None:
        await self._filing.add_folder(folder)

    @override
    async def get_folder(
        self,
        workspace_id: UUID,
        folder_id: UUID,
    ) -> ProjectFolder | None:
        return await self._filing.get_folder(workspace_id, folder_id)

    @override
    async def get_folder_by_name(
        self,
        workspace_id: UUID,
        name: str,
    ) -> ProjectFolder | None:
        return await self._filing.get_folder_by_name(workspace_id, name)

    @override
    async def list_folders(self, workspace_id: UUID) -> list[ProjectFolder]:
        return await self._filing.list_folders(workspace_id)

    @override
    async def save_folder(self, folder: ProjectFolder) -> None:
        await self._filing.save_folder(folder)

    @override
    async def unfile_projects_in_folder(
        self,
        workspace_id: UUID,
        folder_id: UUID,
    ) -> None:
        await self._filing.unfile_projects_in_folder(workspace_id, folder_id)

    @override
    async def remove_folder(self, folder: ProjectFolder) -> None:
        await self._filing.remove_folder(folder)

    # --- Filing: organization and per-user state ---------------------------------

    @override
    async def get_organization(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
    ) -> ProjectOrganization | None:
        return await self._filing.get_organization(
            workspace_id=workspace_id,
            project_id=project_id,
        )

    @override
    async def save_organization(self, organization: ProjectOrganization) -> None:
        await self._filing.save_organization(organization)

    @override
    async def get_user_state(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        user_id: UUID,
    ) -> UserProjectState | None:
        return await self._filing.get_user_state(
            workspace_id=workspace_id,
            project_id=project_id,
            user_id=user_id,
        )

    @override
    async def save_user_state(self, state: UserProjectState) -> None:
        await self._filing.save_user_state(state)

    @override
    async def titles_referencing_artifact(
        self,
        workspace_id: UUID,
        artifact_id: UUID,
    ) -> dict[UUID, str]:
        return await project_browser.titles_referencing_artifact(
            self._session,
            workspace_id,
            artifact_id,
        )


def _checkpoint_from_row(row: RowMapping) -> ProjectCheckpoint:
    return ProjectCheckpoint(
        workspace_id=cast(UUID, row["workspace_id"]),
        project_id=cast(UUID, row["project_id"]),
        revision=cast(int, row["revision"]),
        name=cast(str, row["name"]),
        document=cast(ProjectDocument, row["document"]),
        created_at=row["created_at"],
    )
