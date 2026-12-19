"""Checked marks in SQL (spec B6): one row per marked item, replaced and removed.

Runs on the shared ``database`` fixture: SQLite always, and PostgreSQL in a per-test
schema when ``GRAFY_TEST_POSTGRES_URL`` names an empty disposable database.
"""

from collections.abc import AsyncIterator
from datetime import UTC, datetime
from uuid import UUID

import pytest
from grafy_core.ports.output_checks import OutputCheck, OutputPortRef
from grafy_persistence import schema
from grafy_persistence.adapters.repositories.output_checks import (
    SqlOutputCheckRepository,
)
from grafy_persistence.database import Database
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork
from grafy_testkit.persistence.database import database as _base_database_fixture
from sqlalchemy import delete, insert, select

base_database = _base_database_fixture

WORKSPACE_ONE = UUID("00000000-0000-0000-0000-000000000001")
WORKSPACE_TWO = UUID("00000000-0000-0000-0000-000000000002")
ANNA = UUID("00000000-0000-0000-0000-0000000000c1")
PROJECT_ID = UUID("00000000-0000-0000-0000-0000000000b1")
READING_ONE = UUID("00000000-0000-0000-0000-0000000000a1")
READING_TWO = UUID("00000000-0000-0000-0000-0000000000a2")
T1 = datetime(2026, 12, 1, 10, 0, tzinfo=UTC)
T2 = datetime(2026, 12, 1, 11, 0, tzinfo=UTC)

OUTPUT = OutputPortRef(
    workspace_id=WORKSPACE_ONE,
    project_id=PROJECT_ID,
    graph_id="main",
    node_id="read",
    port="text",
)


@pytest.fixture
async def database(base_database: Database) -> AsyncIterator[Database]:
    async with base_database.engine.begin() as connection:
        await connection.execute(
            insert(schema.users).values(
                id=ANNA,
                active=True,
                email_verified=False,
                display_name="Anna",
                created_at=T1,
                updated_at=T1,
            )
        )
        await connection.execute(
            insert(schema.projects).values(
                id=PROJECT_ID,
                workspace_id=WORKSPACE_ONE,
                created_by_user_id=ANNA,
                name="Parish letters",
                created_at=T1,
                updated_at=T1,
            )
        )
    yield base_database


def _check(
    item_key: str,
    *,
    seen: UUID = READING_ONE,
    source_sequence_id: str | None = None,
    checked_at: datetime = T1,
    output: OutputPortRef = OUTPUT,
) -> OutputCheck:
    return OutputCheck(
        output=output,
        item_key=item_key,
        source_sequence_id=source_sequence_id,
        seen_artifact_id=seen,
        checked_by_user_id=ANNA,
        checked_at=checked_at,
    )


@pytest.mark.asyncio
async def test_a_mark_is_written_replaced_and_removed(database: Database) -> None:
    async with database.sessions.begin() as session:
        checks = SqlOutputCheckRepository(session)
        await checks.put(_check("scan-2"))
        await checks.put(_check("index:0", source_sequence_id="seq-1"))
        await checks.put(_check("scan-2", seen=READING_TWO, checked_at=T2))

    async with database.sessions() as session:
        listed = await SqlOutputCheckRepository(session).list_for_output(OUTPUT)
    assert listed == [
        _check("index:0", source_sequence_id="seq-1"),
        _check("scan-2", seen=READING_TWO, checked_at=T2),
    ]

    async with database.sessions.begin() as session:
        checks = SqlOutputCheckRepository(session)
        await checks.remove(OUTPUT, "scan-2")
        await checks.remove(OUTPUT, "never-marked")
    async with database.sessions() as session:
        listed = await SqlOutputCheckRepository(session).list_for_output(OUTPUT)
    assert [check.item_key for check in listed] == ["index:0"]


@pytest.mark.asyncio
async def test_marks_belong_to_one_output(database: Database) -> None:
    other_port = OutputPortRef(
        workspace_id=WORKSPACE_ONE,
        project_id=PROJECT_ID,
        graph_id="main",
        node_id="read",
        port="tables",
    )
    async with database.sessions.begin() as session:
        checks = SqlOutputCheckRepository(session)
        await checks.put(_check("whole"))
        await checks.put(_check("whole", output=other_port, seen=READING_TWO))

    async with database.sessions() as session:
        checks = SqlOutputCheckRepository(session)
        assert [c.seen_artifact_id for c in await checks.list_for_output(OUTPUT)] == [
            READING_ONE
        ]
        assert [
            c.seen_artifact_id for c in await checks.list_for_output(other_port)
        ] == [READING_TWO]
        # Another Workspace naming the same Project id reads nothing.
        foreign = OutputPortRef(
            workspace_id=WORKSPACE_TWO,
            project_id=PROJECT_ID,
            graph_id="main",
            node_id="read",
            port="text",
        )
        assert await checks.list_for_output(foreign) == []


@pytest.mark.asyncio
async def test_a_mark_outlives_its_author_and_not_its_project(
    database: Database,
) -> None:
    async with database.sessions.begin() as session:
        await SqlOutputCheckRepository(session).put(_check("whole"))

    async with database.sessions.begin() as session:
        await session.execute(delete(schema.users).where(schema.users.c.id == ANNA))
    async with database.sessions() as session:
        [kept] = await SqlOutputCheckRepository(session).list_for_output(OUTPUT)
    assert kept.checked_by_user_id is None

    async with database.sessions.begin() as session:
        await session.execute(
            delete(schema.projects).where(schema.projects.c.id == PROJECT_ID)
        )
    async with database.sessions() as session:
        rows = (await session.execute(select(schema.output_checks))).all()
    assert rows == []


@pytest.mark.asyncio
async def test_the_unit_of_work_reaches_the_marks(database: Database) -> None:
    uow = SqlAlchemyUnitOfWork(database.sessions)
    async with uow:
        await uow.output_checks.put(_check("whole"))
        await uow.commit()
    async with uow:
        assert [
            check.item_key for check in await uow.output_checks.list_for_output(OUTPUT)
        ] == ["whole"]
