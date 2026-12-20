"""Instance pointers and bounded history on the caller’s SQL session (ADR 0020)."""

import hashlib
import json
from collections.abc import Awaitable, Callable, Mapping
from datetime import timedelta
from typing import Any, cast
from uuid import UUID

from grafy_core.artifacts import JsonObject
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.results import (
    FailureRecord,
    InstanceHistoryEntry,
    InstancePointer,
    StoredResult,
)
from pydantic import TypeAdapter
from sqlalchemy import RowMapping, Table, and_, delete, insert, select
from sqlalchemy.ext.asyncio import AsyncSession

from grafy_persistence import schema

from grafy_persistence.adapters.repositories.runs import (
    stored_failure_code,
    stored_failure_detail,
)


def instance_digest(instance: InstanceKey) -> str:
    """SHA-256 of the canonical JSON of the *full* instance key.

    The JSON itself cannot serve as a portable PostgreSQL primary key, so its
    digest keys the pointer row; the key's coordinates are stored beside it and
    read back as the original ``InstanceKey``. Two keys differing in any field,
    including ``call_path`` or ``map_index``, digest differently.
    """
    canonical = json.dumps(
        {
            "project_id": instance.project_id,
            "graph_id": instance.graph_id,
            "call_path": list(instance.call_path),
            "node_id": instance.node_id,
            "map_index": instance.map_index,
        },
        sort_keys=True,
        separators=(",", ":"),
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


_CALL_PATH = TypeAdapter(list[str])


def _pointer_key_from_row(row: RowMapping) -> InstanceKey:
    call_path = row["call_path"]
    return InstanceKey(
        project_id=str(cast(UUID, row["project_id"])),
        graph_id=cast(str, row["graph_id"]),
        call_path=tuple(_CALL_PATH.validate_python(call_path, strict=True)),
        node_id=cast(str, row["node_id"]),
        map_index=None if row["map_index"] is None else int(row["map_index"]),
    )


def _pointer_from_row(row: RowMapping) -> InstancePointer:
    failure_fingerprint = row["failure_fingerprint"]
    return InstancePointer(
        last_result_fingerprint=row["last_result_fingerprint"],
        last_failure=(
            None
            if failure_fingerprint is None
            else FailureRecord(
                fingerprint=cast(str, failure_fingerprint),
                message=cast(str, row["failure_message"]),
                failed_at=row["failed_at"],
                code=stored_failure_code(row["failure_code"]),
                detail=stored_failure_detail(row["failure_detail"]),
            )
        ),
    )


def dialect_insert(session: AsyncSession, table: Table) -> Any:
    dialect_name = session.get_bind().dialect.name
    if dialect_name == "sqlite":
        from sqlalchemy.dialects.sqlite import insert as insert_for_dialect
    elif dialect_name == "postgresql":
        from sqlalchemy.dialects.postgresql import insert as insert_for_dialect
    else:
        raise NotImplementedError(
            f"Run persistence requires SQLite or PostgreSQL; got {dialect_name!r}"
        )
    return insert_for_dialect(table)


def _pointer_insert(
    session: AsyncSession,
    workspace_id: UUID,
    instance: InstanceKey,
) -> Any:
    statement = dialect_insert(session, schema.instance_pointers).values(
        workspace_id=workspace_id,
        instance_digest=instance_digest(instance),
        project_id=UUID(instance.project_id),
        graph_id=instance.graph_id,
        call_path=list(instance.call_path),
        node_id=instance.node_id,
        map_index=instance.map_index,
    )
    return statement


async def get_pointer(
    session: AsyncSession,
    workspace_id: UUID,
    instance: InstanceKey,
) -> InstancePointer | None:
    table = schema.instance_pointers
    row = (
        (
            await session.execute(
                select(table).where(
                    table.c.workspace_id == workspace_id,
                    table.c.instance_digest == instance_digest(instance),
                )
            )
        )
        .mappings()
        .one_or_none()
    )
    return None if row is None else _pointer_from_row(row)


async def list_pointers(
    session: AsyncSession,
    workspace_id: UUID,
    project_id: UUID,
) -> Mapping[InstanceKey, InstancePointer]:
    table = schema.instance_pointers
    rows = (
        (
            await session.execute(
                select(table).where(
                    table.c.workspace_id == workspace_id,
                    table.c.project_id == project_id,
                )
            )
        )
        .mappings()
        .all()
    )
    return {_pointer_key_from_row(row): _pointer_from_row(row) for row in rows}


async def set_success_pointer(
    session: AsyncSession,
    workspace_id: UUID,
    instance: InstanceKey,
    fingerprint: str,
) -> None:
    statement = _pointer_insert(session, workspace_id, instance).values(
        last_result_fingerprint=fingerprint,
        failure_fingerprint=None,
        failure_message=None,
        failed_at=None,
        failure_code=None,
        failure_detail=None,
    )
    await session.execute(
        statement.on_conflict_do_update(
            index_elements=(
                schema.instance_pointers.c.workspace_id,
                schema.instance_pointers.c.instance_digest,
            ),
            set_={
                "last_result_fingerprint": statement.excluded.last_result_fingerprint,
                "failure_fingerprint": None,
                "failure_message": None,
                "failed_at": None,
                "failure_code": None,
                "failure_detail": None,
            },
        )
    )


async def set_failure_pointer(
    session: AsyncSession,
    workspace_id: UUID,
    instance: InstanceKey,
    failure: FailureRecord,
) -> None:
    statement = _pointer_insert(session, workspace_id, instance).values(
        last_result_fingerprint=None,
        failure_fingerprint=failure.fingerprint,
        failure_message=failure.message,
        failed_at=failure.failed_at,
        failure_code=failure.code,
        failure_detail=failure.detail,
    )
    # The previous result pointer is deliberately not in ``set_``: a failure
    # replaces the failure and keeps the instance's last result.
    await session.execute(
        statement.on_conflict_do_update(
            index_elements=(
                schema.instance_pointers.c.workspace_id,
                schema.instance_pointers.c.instance_digest,
            ),
            set_={
                "failure_fingerprint": statement.excluded.failure_fingerprint,
                "failure_message": statement.excluded.failure_message,
                "failed_at": statement.excluded.failed_at,
                "failure_code": statement.excluded.failure_code,
                "failure_detail": statement.excluded.failure_detail,
            },
        )
    )


type _ResultGetter = Callable[[UUID, str], Awaitable[StoredResult | None]]


async def add_history_entry_if_new(
    session: AsyncSession,
    workspace_id: UUID,
    entry: InstanceHistoryEntry,
    *,
    keep: int,
    get_result: _ResultGetter,
) -> InstanceHistoryEntry | None:
    table = schema.instance_result_history
    digest = instance_digest(entry.instance)
    of_instance = and_(
        table.c.workspace_id == workspace_id,
        table.c.instance_digest == digest,
    )
    held = (
        await session.execute(
            select(table.c.id)
            .where(of_instance, table.c.fingerprint == entry.fingerprint)
            .limit(1)
        )
    ).first()
    if held is not None:
        return None
    if await get_result(workspace_id, entry.fingerprint) is None:
        raise RuntimeError(
            f"Result {entry.fingerprint!r} was not stored in its Workspace"
        )
    newest = (
        await session.execute(
            select(table.c.recorded_at)
            .where(of_instance)
            .order_by(table.c.recorded_at.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    if newest is not None and entry.recorded_at <= newest:
        # Newest first is the order of appending, even when two appends
        # read the same clock.
        entry = InstanceHistoryEntry(
            id=entry.id,
            instance=entry.instance,
            fingerprint=entry.fingerprint,
            recorded_at=newest + timedelta(microseconds=1),
            run_id=entry.run_id,
            started_by_user_id=entry.started_by_user_id,
            settings=entry.settings,
        )
    await session.execute(
        insert(table).values(
            id=entry.id,
            workspace_id=workspace_id,
            project_id=UUID(entry.instance.project_id),
            instance_digest=digest,
            fingerprint=entry.fingerprint,
            run_id=entry.run_id,
            started_by_user_id=entry.started_by_user_id,
            settings=entry.settings,
            recorded_at=entry.recorded_at,
        )
    )
    kept = (
        select(table.c.id)
        .where(of_instance)
        .order_by(table.c.recorded_at.desc())
        .limit(keep)
    )
    await session.execute(
        delete(table).where(of_instance, table.c.id.not_in(kept.scalar_subquery()))
    )
    return entry


async def list_history(
    session: AsyncSession,
    workspace_id: UUID,
    instance: InstanceKey,
    *,
    limit: int,
) -> list[InstanceHistoryEntry]:
    table = schema.instance_result_history
    rows = (
        (
            await session.execute(
                select(table)
                .where(
                    table.c.workspace_id == workspace_id,
                    table.c.instance_digest == instance_digest(instance),
                )
                .order_by(table.c.recorded_at.desc())
                .limit(limit)
            )
        )
        .mappings()
        .all()
    )
    # The digest names exactly one key, so every row is of ``instance``.
    return [
        InstanceHistoryEntry(
            id=row["id"],
            instance=instance,
            fingerprint=cast(str, row["fingerprint"]),
            recorded_at=row["recorded_at"],
            run_id=row["run_id"],
            started_by_user_id=row["started_by_user_id"],
            settings=cast(JsonObject | None, row["settings"]),
        )
        for row in rows
    ]


__all__ = [
    "add_history_entry_if_new",
    "dialect_insert",
    "get_pointer",
    "instance_digest",
    "list_history",
    "list_pointers",
    "set_failure_pointer",
    "set_success_pointer",
]
