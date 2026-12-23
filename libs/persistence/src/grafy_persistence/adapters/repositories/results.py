"""Immutable results and map items. Pointer and history writes share this session."""

from collections.abc import Mapping
from datetime import datetime
from typing import cast, override
from uuid import UUID

from grafy_core.artifacts import ArtifactRef, ArtifactRefSequence, JsonObject
from grafy_core.domain.artifact_outputs import ArtifactOutputValue
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.results import (
    FailureRecord,
    InstanceHistoryEntry,
    InstancePointer,
    StoredItemResult,
    StoredResult,
)
from grafy_core.ports.runs import ResultStoreRepositoryPort
from sqlalchemy import RowMapping, String, select
from sqlalchemy.ext.asyncio import AsyncSession

from grafy_persistence import schema

from grafy_persistence.adapters.repositories import result_pointers


class SqlResultStoreRepository(ResultStoreRepositoryPort):
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    @override
    async def artifact_is_referenced(
        self, workspace_id: UUID, artifact_id: UUID
    ) -> bool:
        # Conservative prefilter in SQL: a stored outputs payload that cannot
        # even contain the identity as text is skipped. The decision is then made
        # on the typed refs, so artifact ids appearing only in free metadata
        # text are not references.
        needle = f"%{artifact_id}%"
        rows = (
            await self._session.execute(
                select(schema.node_results.c.outputs).where(
                    schema.node_results.c.workspace_id == workspace_id,
                    schema.node_results.c.outputs.cast(String).like(needle),
                )
            )
        ).all()
        return any(
            _outputs_reference(
                cast(dict[str, ArtifactOutputValue], outputs), artifact_id
            )
            for (outputs,) in rows
        )

    @override
    async def existing_fingerprints(
        self, workspace_id: UUID, fingerprints: set[str]
    ) -> set[str]:
        table = schema.node_results
        found: set[str] = set()
        keys = list(fingerprints)
        # Keep each IN clause below SQLite's variable limit.
        for start in range(0, len(keys), 500):
            rows = await self._session.scalars(
                select(table.c.fingerprint).where(
                    table.c.workspace_id == workspace_id,
                    table.c.fingerprint.in_(keys[start : start + 500]),
                )
            )
            found.update(rows)
        return found

    @override
    async def get_results(
        self, workspace_id: UUID, fingerprints: set[str]
    ) -> dict[str, StoredResult]:
        table = schema.node_results
        found: dict[str, StoredResult] = {}
        keys = list(fingerprints)
        for start in range(0, len(keys), 500):
            rows = await self._session.execute(
                select(table).where(
                    table.c.workspace_id == workspace_id,
                    table.c.fingerprint.in_(keys[start : start + 500]),
                )
            )
            for row in rows.mappings():
                result = _result_from_row(row)
                found[result.fingerprint] = result
        return found

    @override
    async def get_result(
        self,
        workspace_id: UUID,
        fingerprint: str,
    ) -> StoredResult | None:
        table = schema.node_results
        row = (
            (
                await self._session.execute(
                    select(table).where(
                        table.c.workspace_id == workspace_id,
                        table.c.fingerprint == fingerprint,
                    )
                )
            )
            .mappings()
            .one_or_none()
        )
        return None if row is None else _result_from_row(row)

    @override
    async def put_result_if_absent(
        self,
        workspace_id: UUID,
        fingerprint: str,
        outputs: Mapping[str, ArtifactOutputValue],
        *,
        created_at: datetime,
    ) -> StoredResult:
        table = schema.node_results
        statement = result_pointers.dialect_insert(self._session, table).values(
            workspace_id=workspace_id,
            fingerprint=fingerprint,
            outputs=dict(outputs),
            created_at=created_at,
        )
        await self._session.execute(statement.on_conflict_do_nothing())
        # Read the row back whatever happened: on a conflict the insert was a
        # no-op and the original row, unchanged, is the answer.
        row = (
            (
                await self._session.execute(
                    select(table).where(
                        table.c.workspace_id == workspace_id,
                        table.c.fingerprint == fingerprint,
                    )
                )
            )
            .mappings()
            .one()
        )
        return _result_from_row(row)

    @override
    async def get_pointer(
        self,
        workspace_id: UUID,
        instance: InstanceKey,
    ) -> InstancePointer | None:
        return await result_pointers.get_pointer(self._session, workspace_id, instance)

    @override
    async def list_pointers(
        self,
        workspace_id: UUID,
        project_id: UUID,
    ) -> Mapping[InstanceKey, InstancePointer]:
        return await result_pointers.list_pointers(
            self._session, workspace_id, project_id
        )

    @override
    async def set_success_pointer(
        self,
        workspace_id: UUID,
        instance: InstanceKey,
        fingerprint: str,
    ) -> None:
        await result_pointers.set_success_pointer(
            self._session, workspace_id, instance, fingerprint
        )

    @override
    async def set_failure_pointer(
        self,
        workspace_id: UUID,
        instance: InstanceKey,
        failure: FailureRecord,
    ) -> None:
        await result_pointers.set_failure_pointer(
            self._session, workspace_id, instance, failure
        )

    @override
    async def get_item_result(
        self,
        workspace_id: UUID,
        item_fingerprint: str,
    ) -> StoredItemResult | None:
        table = schema.map_item_results
        row = (
            (
                await self._session.execute(
                    select(table).where(
                        table.c.workspace_id == workspace_id,
                        table.c.item_fingerprint == item_fingerprint,
                    )
                )
            )
            .mappings()
            .one_or_none()
        )
        return None if row is None else _item_from_row(row)

    @override
    async def put_item_result_if_absent(
        self,
        workspace_id: UUID,
        item_fingerprint: str,
        outputs: Mapping[str, ArtifactOutputValue],
        output_metadata: JsonObject,
        *,
        created_at: datetime,
    ) -> StoredItemResult:
        table = schema.map_item_results
        statement = result_pointers.dialect_insert(self._session, table).values(
            workspace_id=workspace_id,
            item_fingerprint=item_fingerprint,
            outputs=dict(outputs),
            output_metadata=output_metadata,
            created_at=created_at,
        )
        await self._session.execute(statement.on_conflict_do_nothing())
        # As for results: on a conflict the original item is the answer.
        stored = await self.get_item_result(workspace_id, item_fingerprint)
        if stored is None:
            raise RuntimeError(
                f"Map item {item_fingerprint!r} was not stored in its Workspace"
            )
        return stored

    @override
    async def add_history_entry_if_new(
        self,
        workspace_id: UUID,
        entry: InstanceHistoryEntry,
        *,
        keep: int,
    ) -> InstanceHistoryEntry | None:
        return await result_pointers.add_history_entry_if_new(
            self._session,
            workspace_id,
            entry,
            keep=keep,
            get_result=self.get_result,
        )

    @override
    async def list_history(
        self,
        workspace_id: UUID,
        instance: InstanceKey,
        *,
        limit: int,
    ) -> list[InstanceHistoryEntry]:
        return await result_pointers.list_history(
            self._session, workspace_id, instance, limit=limit
        )


def _result_from_row(row: RowMapping) -> StoredResult:
    return StoredResult(
        fingerprint=cast(str, row["fingerprint"]),
        outputs=cast(dict[str, ArtifactOutputValue], row["outputs"]),
        created_at=row["created_at"],
    )


def _item_from_row(row: RowMapping) -> StoredItemResult:
    return StoredItemResult(
        item_fingerprint=cast(str, row["item_fingerprint"]),
        outputs=cast(dict[str, ArtifactOutputValue], row["outputs"]),
        output_metadata=cast(JsonObject, row["output_metadata"]),
        created_at=row["created_at"],
    )


def _outputs_reference(
    outputs: Mapping[str, ArtifactOutputValue], artifact_id: UUID
) -> bool:
    for value in outputs.values():
        if isinstance(value, ArtifactRefSequence):
            if any(ref.artifact_id == artifact_id for ref in value.item_refs):
                return True
        elif isinstance(value, ArtifactRef) and value.artifact_id == artifact_id:  # pyright: ignore[reportUnnecessaryIsInstance]
            return True
    return False


__all__ = ["SqlResultStoreRepository"]
