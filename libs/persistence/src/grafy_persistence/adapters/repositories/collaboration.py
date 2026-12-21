"""Project heads, command receipts and checkpoint mappings under the head lock."""

from typing import cast, override
from uuid import UUID

from grafy_core.domain.collaboration import (
    ProjectCheckpointMapping,
    ProjectCommandReceipt,
    ProjectHead,
)
from grafy_core.domain.errors import ConcurrentWriteError
from grafy_core.kernel.project import ProjectDocument
from grafy_core.ports.collaboration import CollaborationRepositoryPort
from sqlalchemy import delete, insert, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from grafy_persistence import schema


class SqlCollaborationRepository(CollaborationRepositoryPort):
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    @override
    async def add_head(self, head: ProjectHead) -> None:
        await self._session.execute(
            insert(schema.project_heads).values(_head_values(head))
        )

    @override
    async def get_head(
        self,
        workspace_id: UUID,
        project_id: UUID,
    ) -> ProjectHead | None:
        return await self._read_head(workspace_id, project_id, for_update=False)

    @override
    async def lock_head(
        self,
        workspace_id: UUID,
        project_id: UUID,
    ) -> ProjectHead | None:
        # SQLite elides FOR UPDATE. Acquire its writer lock before reading
        # the head, even when the caller has already started a transaction.
        if self._session.get_bind().dialect.name == "sqlite":
            table = schema.project_heads
            await self._session.execute(
                update(table)
                .where(
                    table.c.workspace_id == workspace_id,
                    table.c.project_id == project_id,
                )
                .values(collaboration_sequence=table.c.collaboration_sequence)
            )
        return await self._read_head(workspace_id, project_id, for_update=True)

    async def _read_head(
        self,
        workspace_id: UUID,
        project_id: UUID,
        *,
        for_update: bool,
    ) -> ProjectHead | None:
        table = schema.project_heads
        projects = schema.projects
        statement = (
            select(table)
            .join(projects, projects.c.id == table.c.project_id)
            .where(
                projects.c.workspace_id == workspace_id,
                projects.c.trashed_at.is_(None),
                table.c.workspace_id == workspace_id,
                table.c.project_id == project_id,
            )
        )
        if for_update:
            statement = statement.with_for_update()
        row = (await self._session.execute(statement)).mappings().one_or_none()
        if row is None:
            return None
        return ProjectHead(
            workspace_id=cast(UUID, row["workspace_id"]),
            project_id=cast(UUID, row["project_id"]),
            room_epoch=cast(UUID, row["room_epoch"]),
            collaboration_sequence=cast(int, row["collaboration_sequence"]),
            checkpoint_sequence=cast(int, row["checkpoint_sequence"]),
            checkpoint_revision=cast(int, row["checkpoint_revision"]),
            name=cast(str, row["name"]),
            document=cast(ProjectDocument, row["document"]),
            updated_at=row["updated_at"],
        )

    @override
    async def save_head(self, head: ProjectHead) -> None:
        await self._session.execute(
            update(schema.project_heads)
            .where(
                schema.project_heads.c.workspace_id == head.workspace_id,
                schema.project_heads.c.project_id == head.project_id,
            )
            .values(_head_values(head))
        )

    @override
    async def remove_head(self, workspace_id: UUID, project_id: UUID) -> None:
        await self._session.execute(
            delete(schema.project_heads).where(
                schema.project_heads.c.workspace_id == workspace_id,
                schema.project_heads.c.project_id == project_id,
            )
        )

    @override
    async def get_receipt(
        self,
        workspace_id: UUID,
        project_id: UUID,
        command_id: UUID,
    ) -> ProjectCommandReceipt | None:
        table = schema.project_command_receipts
        row = (
            (
                await self._session.execute(
                    select(table).where(
                        table.c.workspace_id == workspace_id,
                        table.c.project_id == project_id,
                        table.c.command_id == command_id,
                    )
                )
            )
            .mappings()
            .one_or_none()
        )
        if row is None:
            return None
        return _receipt_from_row(dict(row))

    @override
    async def add_receipt(self, receipt: ProjectCommandReceipt) -> None:
        try:
            await self._session.execute(
                insert(schema.project_command_receipts).values(
                    workspace_id=receipt.workspace_id,
                    project_id=receipt.project_id,
                    command_id=receipt.command_id,
                    command_hmac=receipt.command_hmac,
                    hmac_key_version=receipt.hmac_key_version,
                    actor_kind=receipt.actor_kind.value,
                    actor_user_id=receipt.actor_user_id,
                    room_epoch=receipt.room_epoch,
                    accepted_sequence=receipt.accepted_sequence,
                    outcome=receipt.outcome.value,
                    created_at=receipt.created_at,
                )
            )
        except IntegrityError as exc:
            # The command id is the idempotency key: one accepted command, one row.
            raise ConcurrentWriteError(
                f"Project command receipt already recorded: {receipt.project_id}"
                f"/{receipt.command_id}"
            ) from exc

    @override
    async def get_checkpoint_mapping(
        self,
        workspace_id: UUID,
        project_id: UUID,
        *,
        room_epoch: UUID,
        collaboration_sequence: int,
    ) -> ProjectCheckpointMapping | None:
        table = schema.project_checkpoint_mappings
        row = (
            (
                await self._session.execute(
                    select(table).where(
                        table.c.workspace_id == workspace_id,
                        table.c.project_id == project_id,
                        table.c.room_epoch == room_epoch,
                        table.c.collaboration_sequence == collaboration_sequence,
                    )
                )
            )
            .mappings()
            .one_or_none()
        )
        if row is None:
            return None
        return ProjectCheckpointMapping.model_validate(dict(row))

    @override
    async def add_checkpoint_mapping(
        self,
        mapping: ProjectCheckpointMapping,
    ) -> None:
        try:
            await self._session.execute(
                insert(schema.project_checkpoint_mappings).values(
                    workspace_id=mapping.workspace_id,
                    project_id=mapping.project_id,
                    room_epoch=mapping.room_epoch,
                    collaboration_sequence=mapping.collaboration_sequence,
                    checkpoint_revision=mapping.checkpoint_revision,
                    created_at=mapping.created_at,
                )
            )
        except IntegrityError as exc:
            raise ConcurrentWriteError(
                f"Project checkpoint mapping already recorded: {mapping.project_id}"
                f"/{mapping.room_epoch}/{mapping.collaboration_sequence}"
            ) from exc


def _head_values(head: ProjectHead) -> dict[str, object]:
    return {
        "workspace_id": head.workspace_id,
        "project_id": head.project_id,
        "room_epoch": head.room_epoch,
        "collaboration_sequence": head.collaboration_sequence,
        "checkpoint_sequence": head.checkpoint_sequence,
        "checkpoint_revision": head.checkpoint_revision,
        "name": head.name,
        "document": head.document,
        "updated_at": head.updated_at,
    }


def _receipt_from_row(row: dict[str, object]) -> ProjectCommandReceipt:
    command_hmac = row["command_hmac"]
    row["command_hmac"] = (
        command_hmac.tobytes() if isinstance(command_hmac, memoryview) else command_hmac
    )
    return ProjectCommandReceipt.model_validate(row)
