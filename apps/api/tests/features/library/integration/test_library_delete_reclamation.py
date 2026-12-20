"""Deleting a Library artifact never deletes bytes that another writer can still name.

Digest-addressed writers (Runs, authoring, Reviews) store their bytes before
they add the row that names them. A delete that counted the rows sharing an
object and deleted it after its own commit lost a narrow race: a writer's row
committed in between and then named nothing. These tests stop the delete
between its commit and its storage step, let the writer finish there, and check
what is left.

They run against SQLite and, when ``GRAFY_TEST_POSTGRES_URL`` names an empty
disposable database, against PostgreSQL in a per-test schema. Every unit of work
is marked active for `GuardedStorage`, so storage I/O inside a transaction fails.
"""

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable
from contextvars import ContextVar, Token
from datetime import UTC, datetime, timedelta
from io import BytesIO
from pathlib import Path
from types import TracebackType
from typing import Literal, Self, override
from uuid import uuid4

import pytest
from grafy_api.features.artifacts.mutations import ArtifactMutations
from grafy_api.features.library.service import LibraryService
from grafy_core.artifacts import (
    ArtifactExportFormat,
    ArtifactObject,
    LibraryProvenance,
)
from grafy_core.contracts.files import CSV_FILE
from grafy_core.domain.uploads import Upload
from grafy_core.ports.storage import SaveFileCommand, StoredFile
from grafy_core.runtime.artifact_values import ArtifactFiles
from grafy_persistence.database import Database
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork
from grafy_storage import LocalFileObjectStore
from grafy_testkit.fakes.transactions import GuardedStorage, active_uows
from grafy_testkit.persistence.database import WORKSPACE_ONE
from grafy_testkit.persistence.database import database as _base_database_fixture

base_database = _base_database_fixture

BUCKET = "artifacts"
CONTENT = b"station,salinity\nA,34.2\n"


class PausingUnitOfWork(SqlAlchemyUnitOfWork):
    """A unit of work `GuardedStorage` sees as active, which can pause once a commit closes.

    `pause_after_commit` runs once, after the first block that committed has
    exited: the transaction is over and the caller has not yet taken its next
    step.
    """

    def __init__(self, database: Database) -> None:
        super().__init__(database.sessions, cleanups=database.cleanups)
        self._active: ContextVar[Token[int] | None] = ContextVar(
            "pausing_unit_of_work_active", default=None
        )
        self._committed = False
        self.pause_after_commit: Callable[[], Awaitable[None]] | None = None

    @override
    async def __aenter__(self) -> Self:
        self._active.set(active_uows.set(active_uows.get() + 1))
        self._committed = False
        try:
            _ = await super().__aenter__()
        except BaseException:
            self._leave()
            raise
        return self

    @override
    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        traceback: TracebackType | None,
    ) -> None:
        try:
            await super().__aexit__(exc_type, exc, traceback)
        finally:
            self._leave()
        pause = self.pause_after_commit
        if pause is None or not self._committed or exc_type is not None:
            return
        self.pause_after_commit = None
        await pause()

    @override
    async def commit(self) -> None:
        await super().commit()
        self._committed = True

    def _leave(self) -> None:
        token = self._active.get()
        assert token is not None
        self._active.set(None)
        active_uows.reset(token)


class NoExports:
    def export_formats(self, artifact: ArtifactObject) -> list[ArtifactExportFormat]:
        del artifact
        return []


@pytest.fixture
async def database(base_database: Database) -> AsyncIterator[Database]:
    yield base_database


@pytest.fixture
def storage(tmp_path: Path) -> GuardedStorage:
    return GuardedStorage(LocalFileObjectStore(tmp_path / "objects"))


def file_row(stored: StoredFile, *, saved: bool = False) -> ArtifactObject:
    return ArtifactObject(
        workspace_id=WORKSPACE_ONE,
        artifact_type=CSV_FILE.key.id,
        schema_version=CSV_FILE.key.schema_version,
        content_type="text/csv",
        storage_backend="local",
        bucket=stored.bucket,
        object_key=stored.path,
        byte_size=stored.byte_size,
        sha256=stored.sha256,
        library_provenance=(
            LibraryProvenance.from_authored(
                saved_at=datetime.now(UTC), name="salinity.csv"
            )
            if saved
            else None
        ),
    )


async def store_digest_addressed(storage: GuardedStorage) -> StoredFile:
    """Store bytes the way every digest-addressed writer does, before any row."""

    files = ArtifactFiles(storage, BUCKET, WORKSPACE_ONE)
    return await files.save(CSV_FILE, CONTENT, content_type="text/csv", suffix=".csv")


async def add_row(database: Database, artifact: ArtifactObject) -> None:
    async with PausingUnitOfWork(database) as uow:
        await uow.artifacts.add(artifact)
        await uow.commit()


@pytest.mark.parametrize("writer_stores", ["before_the_delete", "in_the_window"])
async def test_a_row_committed_between_delete_and_reclaim_keeps_its_bytes(
    database: Database,
    storage: GuardedStorage,
    writer_stores: Literal["before_the_delete", "in_the_window"],
) -> None:
    stored = await store_digest_addressed(storage)
    saved = file_row(stored, saved=True)
    await add_row(database, saved)

    # A Run producing identical content stores the same digest-addressed key.
    # Storing before the delete opens means no count could see the coming row.
    rewritten = (
        await store_digest_addressed(storage)
        if writer_stores == "before_the_delete"
        else None
    )
    delete_committed = asyncio.Event()
    writer_committed = asyncio.Event()

    async def concurrent_writer() -> ArtifactObject:
        await delete_committed.wait()
        again = rewritten or await store_digest_addressed(storage)
        assert again.path == stored.path
        produced = file_row(again)
        await add_row(database, produced)
        writer_committed.set()
        return produced

    async def between_commit_and_reclaim() -> None:
        delete_committed.set()
        await writer_committed.wait()

    # Created before any unit of work is entered, so the writer's storage calls
    # are not counted as inside the delete's transaction.
    uow = PausingUnitOfWork(database)
    uow.pause_after_commit = between_commit_and_reclaim
    async with asyncio.TaskGroup() as group:
        writer = group.create_task(concurrent_writer())
        await LibraryService(
            uow, NoExports(), {}, storage, artifact_removal=ArtifactMutations()
        ).delete_artifact(workspace_id=WORKSPACE_ONE, artifact_id=saved.id)
        assert uow.pause_after_commit is None, "the delete never reached the window"
    produced = writer.result()

    async with PausingUnitOfWork(database) as check:
        rows = await check.artifacts.get_many(WORKSPACE_ONE, [saved.id, produced.id])
    assert set(rows) == {produced.id}
    kept = await storage.stat(BUCKET, stored.path)
    assert kept is not None and kept.byte_size == len(CONTENT)


async def test_the_last_row_of_a_digest_addressed_object_leaves_its_bytes(
    database: Database, storage: GuardedStorage
) -> None:
    """With no writer at all the bytes stay too: nothing can tell the delete one is coming."""

    stored = await store_digest_addressed(storage)
    saved = file_row(stored, saved=True)
    await add_row(database, saved)

    await LibraryService(
        PausingUnitOfWork(database),
        NoExports(),
        {},
        storage,
        artifact_removal=ArtifactMutations(),
    ).delete_artifact(workspace_id=WORKSPACE_ONE, artifact_id=saved.id)

    async with PausingUnitOfWork(database) as check:
        assert await check.artifacts.get(WORKSPACE_ONE, saved.id) is None
        assert await check.artifacts.list_library(WORKSPACE_ONE) == []
    assert await storage.stat(BUCKET, stored.path) is not None


async def test_an_uploads_own_object_is_deleted_after_the_commit(
    database: Database, storage: GuardedStorage
) -> None:
    upload_id = uuid4()
    upload = Upload(
        workspace_id=WORKSPACE_ONE,
        upload_id=upload_id,
        original_filename="salinity.csv",
        bucket=BUCKET,
        object_key=f"objects/{upload_id}",
        expected_size=len(CONTENT),
        content_type="text/csv",
    )
    async with PausingUnitOfWork(database) as uow:
        await uow.uploads.add(upload)
        await uow.commit()
    stored = await storage.save(
        SaveFileCommand(
            bucket=BUCKET,
            path=upload.object_key,
            stream=BytesIO(CONTENT),
            content_type="text/csv",
            metadata={},
        )
    )
    saved = file_row(stored, saved=True)
    async with PausingUnitOfWork(database) as uow:
        await uow.artifacts.add(saved)
        finalized = await uow.uploads.finalize_if_pending(
            WORKSPACE_ONE,
            upload_id,
            actual_size=len(CONTENT),
            sha256=stored.sha256,
            artifact_type=saved.artifact_type,
            artifact_schema_version=saved.schema_version,
            artifact_id=saved.id,
            completed_at=datetime.now(UTC),
            not_older_than=datetime.now(UTC) - timedelta(hours=1),
        )
        assert finalized is not None
        await uow.commit()

    await LibraryService(
        PausingUnitOfWork(database),
        NoExports(),
        {},
        storage,
        artifact_removal=ArtifactMutations(),
    ).delete_artifact(workspace_id=WORKSPACE_ONE, artifact_id=saved.id)

    async with PausingUnitOfWork(database) as check:
        assert await check.artifacts.get(WORKSPACE_ONE, saved.id) is None
    assert await storage.stat(BUCKET, upload.object_key) is None
