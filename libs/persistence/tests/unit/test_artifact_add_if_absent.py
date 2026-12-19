"""`add_if_absent` absorbs a conflict on the artifact id and nothing else.

Runs against SQLite and, when ``GRAFY_TEST_POSTGRES_URL`` names an empty disposable
database, against PostgreSQL in a per-test schema. The in-memory repository is held
to the same contract at the end.
"""

import asyncio
from collections.abc import AsyncIterator
from uuid import UUID

import pytest
from sqlalchemy.exc import IntegrityError

from grafy_core.artifacts import ArtifactObject
from grafy_core.runtime.in_memory import InMemoryDataStore, InMemoryUnitOfWork
from grafy_persistence.database import Database
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork
from grafy_testkit.persistence.database import WORKSPACE_ONE, WORKSPACE_TWO
from grafy_testkit.persistence.database import database as _base_database_fixture

base_database = _base_database_fixture

ARGUMENT_ID = UUID("00000000-0000-0000-0000-00000000a001")


@pytest.fixture
async def database(base_database: Database) -> AsyncIterator[Database]:
    yield base_database


def inline(
    artifact_id: UUID | None = None,
    *,
    workspace_id: UUID = WORKSPACE_ONE,
    written_by: str = "first",
) -> ArtifactObject:
    artifact = ArtifactObject(
        workspace_id=workspace_id,
        artifact_type="text.value",
        schema_version=1,
        content_type="application/json",
        storage_backend="inline",
        inline_payload={"value": "same"},
        byte_size=16,
        sha256="a" * 64,
        metadata={"written_by": written_by},
    )
    if artifact_id is not None:
        artifact.id = artifact_id
    return artifact


async def stored(database: Database, artifact_id: UUID) -> ArtifactObject | None:
    async with SqlAlchemyUnitOfWork(database.sessions) as uow:
        return await uow.artifacts.get(WORKSPACE_ONE, artifact_id)


async def test_the_first_insert_wins_and_the_caller_object_stays_detached(
    database: Database,
) -> None:
    first = inline(ARGUMENT_ID)
    async with SqlAlchemyUnitOfWork(database.sessions) as uow:
        assert await uow.artifacts.add_if_absent(first)
        # A value, not a tracked row: this edit is not written by the commit.
        first.library_name = "not persisted"
        first.metadata["written_by"] = "changed"
        assert first.inline_payload is not None
        first.inline_payload["value"] = "changed"
        await uow.commit()

    async with SqlAlchemyUnitOfWork(database.sessions) as uow:
        assert not await uow.artifacts.add_if_absent(
            inline(ARGUMENT_ID, written_by="second")
        )
        await uow.commit()

    row = await stored(database, ARGUMENT_ID)
    assert row is not None
    assert row.metadata == {"written_by": "first"}
    assert row.library_name is None
    assert row.inline_payload == {"value": "same"}


async def test_a_pending_add_of_the_same_id_counts_as_present(
    database: Database,
) -> None:
    async with SqlAlchemyUnitOfWork(database.sessions) as uow:
        await uow.artifacts.add(inline(ARGUMENT_ID))
        assert not await uow.artifacts.add_if_absent(
            inline(ARGUMENT_ID, written_by="second")
        )
        await uow.commit()

    row = await stored(database, ARGUMENT_ID)
    assert row is not None and row.metadata == {"written_by": "first"}


async def test_unrelated_pending_writes_commit_alongside(database: Database) -> None:
    unrelated = inline()
    async with SqlAlchemyUnitOfWork(database.sessions) as uow:
        await uow.artifacts.add(unrelated)
        assert await uow.artifacts.add_if_absent(inline(ARGUMENT_ID))
        await uow.commit()

    assert await stored(database, unrelated.id) is not None
    assert await stored(database, ARGUMENT_ID) is not None


async def test_an_unrelated_pending_collision_is_raised_not_absorbed(
    database: Database,
) -> None:
    existing = inline()
    async with SqlAlchemyUnitOfWork(database.sessions) as uow:
        await uow.artifacts.add(existing)
        await uow.commit()

    with pytest.raises(IntegrityError):
        async with SqlAlchemyUnitOfWork(database.sessions) as uow:
            await uow.artifacts.add(inline(existing.id, written_by="duplicate"))
            _ = await uow.artifacts.add_if_absent(inline(ARGUMENT_ID))

    assert await stored(database, ARGUMENT_ID) is None
    row = await stored(database, existing.id)
    assert row is not None and row.metadata == {"written_by": "first"}


async def test_rollback_discards_the_insert(database: Database) -> None:
    async with SqlAlchemyUnitOfWork(database.sessions) as uow:
        assert await uow.artifacts.add_if_absent(inline(ARGUMENT_ID))
        await uow.rollback()
        # Gone with the rollback, so the id is free again in the same unit of work.
        assert await uow.artifacts.get(WORKSPACE_ONE, ARGUMENT_ID) is None
        assert await uow.artifacts.add_if_absent(inline(ARGUMENT_ID))
        await uow.rollback()

    assert await stored(database, ARGUMENT_ID) is None


async def test_an_id_held_by_another_workspace_is_not_inserted(
    database: Database,
) -> None:
    async with SqlAlchemyUnitOfWork(database.sessions) as uow:
        assert await uow.artifacts.add_if_absent(
            inline(ARGUMENT_ID, workspace_id=WORKSPACE_TWO)
        )
        await uow.commit()

    async with SqlAlchemyUnitOfWork(database.sessions) as uow:
        assert not await uow.artifacts.add_if_absent(inline(ARGUMENT_ID))
        assert await uow.artifacts.get(WORKSPACE_ONE, ARGUMENT_ID) is None
        await uow.commit()


async def test_racing_writers_insert_once(database: Database) -> None:
    second_started = asyncio.Event()

    async def second_writer() -> bool:
        # Its own unit of work: the task inherits the first writer's context.
        async with SqlAlchemyUnitOfWork(database.sessions) as uow:
            second_started.set()
            # On PostgreSQL this waits on the first writer's uncommitted row; on
            # SQLite on its write lock. Either way it ends after that commit.
            inserted = await uow.artifacts.add_if_absent(
                inline(ARGUMENT_ID, written_by="second")
            )
            await uow.commit()
            return inserted

    async with SqlAlchemyUnitOfWork(database.sessions) as uow:
        assert await uow.artifacts.add_if_absent(inline(ARGUMENT_ID))
        second = asyncio.create_task(second_writer())
        await second_started.wait()
        await uow.commit()

    assert not await second
    row = await stored(database, ARGUMENT_ID)
    assert row is not None and row.metadata == {"written_by": "first"}


async def test_the_in_memory_repository_keeps_the_same_contract() -> None:
    units = InMemoryUnitOfWork()
    async with units as uow:
        assert await uow.artifacts.add_if_absent(inline(ARGUMENT_ID))
        assert not await uow.artifacts.add_if_absent(
            inline(ARGUMENT_ID, written_by="second")
        )
        await uow.rollback()
        assert await uow.artifacts.get(WORKSPACE_ONE, ARGUMENT_ID) is None

    first = inline(ARGUMENT_ID)
    async with units as uow:
        assert await uow.artifacts.add_if_absent(first)
        first.library_name = "not persisted"
        first.metadata["written_by"] = "changed"
        assert first.inline_payload is not None
        first.inline_payload["value"] = "changed"
        await uow.commit()

    async with units as uow:
        assert not await uow.artifacts.add_if_absent(
            inline(ARGUMENT_ID, workspace_id=WORKSPACE_TWO)
        )
        row = await uow.artifacts.get(WORKSPACE_ONE, ARGUMENT_ID)
    assert row is not None
    assert row.metadata == {"written_by": "first"}
    assert row.library_name is None
    assert row.inline_payload == {"value": "same"}


async def test_two_units_of_work_share_the_in_memory_store_lock() -> None:
    store = InMemoryDataStore()
    started = asyncio.Event()
    unrelated = inline()

    async def write_again() -> bool:
        started.set()
        async with InMemoryUnitOfWork(store) as uow:
            inserted = await uow.artifacts.add_if_absent(
                inline(ARGUMENT_ID, written_by="second")
            )
            await uow.commit()
            return inserted

    async with InMemoryUnitOfWork(store) as uow:
        assert await uow.artifacts.add_if_absent(inline(ARGUMENT_ID))
        await uow.artifacts.add(unrelated)
        second = asyncio.create_task(write_again())
        await started.wait()
        await uow.commit()
    assert not await second
    assert set(store.artifacts) == {ARGUMENT_ID, unrelated.id}
    assert store.artifacts[ARGUMENT_ID].metadata == {"written_by": "first"}
