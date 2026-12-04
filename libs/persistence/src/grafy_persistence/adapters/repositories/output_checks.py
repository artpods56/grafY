from typing import override
from uuid import UUID

from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert as postgresql_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.engine import RowMapping
from sqlalchemy.ext.asyncio import AsyncSession

from grafy_core.ports.output_checks import (
    OutputCheck,
    OutputCheckRepositoryPort,
    OutputPortRef,
)
from grafy_persistence.schema import output_checks

_KEY_COLUMNS = (
    "workspace_id",
    "project_id",
    "graph_id",
    "node_id",
    "port",
    "item_key",
)


def _of_output(output: OutputPortRef):
    return (
        output_checks.c.workspace_id == output.workspace_id,
        output_checks.c.project_id == output.project_id,
        output_checks.c.graph_id == output.graph_id,
        output_checks.c.node_id == output.node_id,
        output_checks.c.port == output.port,
    )


def _check_from_row(output: OutputPortRef, row: RowMapping) -> OutputCheck:
    checked_by = row["checked_by_user_id"]
    return OutputCheck(
        output=output,
        item_key=row["item_key"],
        source_sequence_id=row["source_sequence_id"],
        seen_artifact_id=UUID(str(row["seen_artifact_id"])),
        checked_by_user_id=None if checked_by is None else UUID(str(checked_by)),
        checked_at=row["checked_at"],
    )


class SqlOutputCheckRepository(OutputCheckRepositoryPort):
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    @override
    async def list_for_output(self, output: OutputPortRef) -> list[OutputCheck]:
        rows = await self._session.execute(
            select(output_checks)
            .where(*_of_output(output))
            .order_by(output_checks.c.item_key)
        )
        return [_check_from_row(output, row) for row in rows.mappings()]

    @override
    async def put(self, check: OutputCheck) -> None:
        insert = (
            sqlite_insert
            if self._session.get_bind().dialect.name == "sqlite"
            else postgresql_insert
        )
        output = check.output
        statement = insert(output_checks).values(
            workspace_id=output.workspace_id,
            project_id=output.project_id,
            graph_id=output.graph_id,
            node_id=output.node_id,
            port=output.port,
            item_key=check.item_key,
            source_sequence_id=check.source_sequence_id,
            seen_artifact_id=check.seen_artifact_id,
            checked_by_user_id=check.checked_by_user_id,
            checked_at=check.checked_at,
        )
        await self._session.execute(
            statement.on_conflict_do_update(
                index_elements=list(_KEY_COLUMNS),
                set_={
                    "source_sequence_id": statement.excluded.source_sequence_id,
                    "seen_artifact_id": statement.excluded.seen_artifact_id,
                    "checked_by_user_id": statement.excluded.checked_by_user_id,
                    "checked_at": statement.excluded.checked_at,
                },
            )
        )

    @override
    async def remove(self, output: OutputPortRef, item_key: str) -> None:
        await self._session.execute(
            delete(output_checks).where(
                *_of_output(output), output_checks.c.item_key == item_key
            )
        )
