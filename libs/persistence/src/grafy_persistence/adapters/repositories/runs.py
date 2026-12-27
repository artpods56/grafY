"""Run records and the failure fields shared with instance pointers (ADR 0020)."""

from datetime import datetime
from typing import cast, override
from uuid import UUID

from grafy_core.domain.run_failures import (
    FailureCode,
    FailureDetail,
    known_failure_code,
)
from grafy_core.domain.runs import Run, RunStatus, RunStep, RunTarget
from grafy_core.ports.runs import RunRepositoryPort
from pydantic import BaseModel, ConfigDict, TypeAdapter
from sqlalchemy import RowMapping, and_, bindparam, insert, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from grafy_persistence import schema


def _targets_to_storage(targets: tuple[RunTarget, ...]) -> list[dict[str, object]]:
    return [
        {"node_id": target.node_id, "call_path": list(target.call_path)}
        for target in targets
    ]


class _StoredRunTarget(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    node_id: str
    call_path: list[str]


_RUN_TARGETS = TypeAdapter(list[_StoredRunTarget])
_SOURCE_NAMES = TypeAdapter(list[str])


def _targets_from_storage(value: object) -> tuple[RunTarget, ...]:
    return tuple(
        RunTarget(node_id=target.node_id, call_path=tuple(target.call_path))
        for target in _RUN_TARGETS.validate_python(value, strict=True)
    )


def stored_failure_code(value: object) -> FailureCode | None:
    """A stored code, or ``internal`` for one this build no longer knows."""

    if value is None:
        return None
    return known_failure_code(value) or "internal"


def stored_failure_detail(value: object) -> FailureDetail | None:
    if not isinstance(value, dict):
        return None
    entries = cast(dict[object, object], value)
    return {str(key): item for key, item in entries.items()}


def _run_from_row(row: RowMapping) -> Run:
    names = row["source_names"]
    return Run(
        workspace_id=cast(UUID, row["workspace_id"]),
        project_id=cast(UUID, row["project_id"]),
        scope_graph_id=cast(str | None, row["scope_graph_id"]),
        targets=_targets_from_storage(row["targets"]),
        source_names=(
            None
            if names is None
            else tuple(_SOURCE_NAMES.validate_python(names, strict=True))
        ),
        started_by_user_id=row["started_by_user_id"],
        id=cast(UUID, row["id"]),
        status=RunStatus(cast(str, row["status"])),
        created_at=row["created_at"],
        finished_at=row["finished_at"],
        error=row["error"],
        error_code=stored_failure_code(row["error_code"]),
        error_detail=stored_failure_detail(row["error_detail"]),
    )


class SqlRunRepository(RunRepositoryPort):
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    @override
    async def add(self, run: Run) -> None:
        await self._session.execute(
            insert(schema.project_runs).values(
                id=run.id,
                workspace_id=run.workspace_id,
                project_id=run.project_id,
                scope_graph_id=run.scope_graph_id,
                targets=_targets_to_storage(run.targets),
                source_names=run.source_names,
                started_by_user_id=run.started_by_user_id,
                status=run.status.value,
                created_at=run.created_at,
                finished_at=run.finished_at,
                error=run.error,
                error_code=run.error_code,
                error_detail=run.error_detail,
            )
        )

        if run.steps:
            await self._session.execute(
                insert(schema.project_run_steps),
                [
                    dict(
                        run_id=run.id,
                        ordinal=step.ordinal,
                        node_id=step.node_id,
                        call_path=step.call_path,
                        operator_id=step.operator_id,
                        needs=step.needs,
                        status=step.status,
                        started_at=step.started_at,
                        finished_at=step.finished_at,
                    )
                    for step in run.steps
                ],
            )

    @override
    async def save_steps(self, run: Run, steps: tuple[RunStep, ...]) -> None:
        if not steps:
            return
        table = schema.project_run_steps
        parent = schema.project_runs
        scope = select(parent.c.id).where(
            parent.c.id == run.id,
            parent.c.workspace_id == run.workspace_id,
            parent.c.project_id == run.project_id,
        )
        await self._session.execute(
            update(table)
            .where(
                table.c.run_id.in_(scope), table.c.ordinal == bindparam("step_index")
            )
            .values(
                status=bindparam("state"),
                started_at=bindparam("start_time"),
                finished_at=bindparam("end_time"),
            ),
            [
                dict(
                    step_index=step.ordinal,
                    state=step.status,
                    start_time=step.started_at,
                    end_time=step.finished_at,
                )
                for step in steps
            ],
        )

    @override
    async def get(
        self,
        workspace_id: UUID,
        project_id: UUID,
        run_id: UUID,
    ) -> Run | None:
        table = schema.project_runs
        row = (
            (
                await self._session.execute(
                    select(table).where(
                        table.c.workspace_id == workspace_id,
                        table.c.project_id == project_id,
                        table.c.id == run_id,
                    )
                )
            )
            .mappings()
            .one_or_none()
        )
        if row is None:
            return None
        run = _run_from_row(row)
        steps = schema.project_run_steps
        records = (
            await self._session.execute(
                select(steps).where(steps.c.run_id == run.id).order_by(steps.c.ordinal)
            )
        ).mappings()
        run.steps = tuple(
            RunStep(
                ordinal=item["ordinal"],
                node_id=item["node_id"],
                call_path=tuple(item["call_path"]),
                operator_id=item["operator_id"],
                needs=tuple(item["needs"]),
                status=item["status"],
                started_at=item["started_at"],
                finished_at=item["finished_at"],
            )
            for item in records
        )
        return run

    @override
    async def save(self, run: Run) -> None:
        # A transition writes status, finish stamp and the error fields, and
        # nothing else.
        # The WHERE is scoped to the Run's full identity, so a Run that is not
        # this Workspace's and this Project's row is silently not this row's.
        await self._session.execute(
            update(schema.project_runs)
            .where(
                schema.project_runs.c.workspace_id == run.workspace_id,
                schema.project_runs.c.project_id == run.project_id,
                schema.project_runs.c.id == run.id,
            )
            .values(
                status=run.status.value,
                finished_at=run.finished_at,
                error=run.error,
                error_code=run.error_code,
                error_detail=run.error_detail,
            )
        )

    @override
    async def list_for_project(
        self,
        workspace_id: UUID,
        project_id: UUID,
        *,
        active_only: bool = False,
        scope_graph_id: str | None = None,
        before: Run | None = None,
        limit: int = 50,
    ) -> list[Run]:
        table = schema.project_runs
        statement = (
            select(table)
            .where(
                table.c.workspace_id == workspace_id,
                table.c.project_id == project_id,
            )
            .order_by(table.c.created_at.desc(), table.c.id.asc())
            .limit(limit)
        )
        if active_only:
            statement = statement.where(table.c.status == RunStatus.RUNNING.value)
        if scope_graph_id is not None:
            statement = statement.where(table.c.scope_graph_id == scope_graph_id)
        if before is not None:
            # The rows after the cursor in this very order: older, or as old
            # with a greater id.
            statement = statement.where(
                or_(
                    table.c.created_at < before.created_at,
                    and_(
                        table.c.created_at == before.created_at,
                        table.c.id > before.id,
                    ),
                )
            )
        rows = (await self._session.execute(statement)).mappings().all()
        return [_run_from_row(row) for row in rows]

    @override
    async def interrupt_unfinished(self, *, at: datetime, error: str) -> list[Run]:
        table = schema.project_runs
        statement = select(table).where(table.c.status == RunStatus.RUNNING.value)
        if self._session.get_bind().dialect.name == "postgresql":
            # Lock the rows a concurrent owner might be finishing; the API holds
            # the single-owner lease at startup, so this only closes the race
            # against a transaction that committed but was not yet observed.
            statement = statement.with_for_update()
        rows = (await self._session.execute(statement)).mappings().all()
        runs = [_run_from_row(row) for row in rows]
        if not runs:
            return []
        await self._session.execute(
            update(table)
            .where(table.c.id.in_([run.id for run in runs]))
            .where(table.c.status == RunStatus.RUNNING.value)
            .values(
                status=RunStatus.INTERRUPTED.value,
                finished_at=at,
                error=error,
                error_code="interrupted",
                error_detail=None,
            )
        )
        steps = schema.project_run_steps
        await self._session.execute(
            update(steps)
            .where(
                steps.c.run_id.in_([run.id for run in runs]),
                steps.c.status.in_(("pending", "running")),
            )
            .values(status="interrupted", finished_at=at)
        )
        for run in runs:
            run.status = RunStatus.INTERRUPTED
            run.finished_at = at
            run.error = error
            run.error_code = "interrupted"
            run.error_detail = None
        return runs
