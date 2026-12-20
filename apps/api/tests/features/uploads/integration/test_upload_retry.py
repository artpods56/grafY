"""SQL completion retries must return the winning upload after losing the write."""

import asyncio
from io import BytesIO
from pathlib import Path

import pytest
from grafy_api.features.artifacts.mutations import ArtifactMutations
from grafy_api.features.uploads.contracts import UploadServiceConfig
from grafy_api.features.uploads.errors import RegisterStoredArtifactError
from grafy_api.features.uploads.register_stored import register_stored
from grafy_api.features.uploads.service import UploadService
from grafy_core.domain.uploads import UploadStatus
from grafy_core.contracts.files import BUILTIN_FILE_FORMATS, build_extension_table
from grafy_core.ports.storage import SaveFileCommand, StoredObjectInfo
from grafy_persistence.database import Database
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork
from grafy_storage.adapters.local import LocalFileObjectStore
from grafy_testkit.persistence.database import WORKSPACE_ONE
from grafy_testkit.persistence.database import database as _database_fixture

database = _database_fixture


async def test_losing_finalize_returns_the_committed_upload_after_rollback(
    database: Database, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def uow_factory() -> SqlAlchemyUnitOfWork:
        return SqlAlchemyUnitOfWork(database.sessions)

    storage = LocalFileObjectStore(tmp_path / "objects")
    service = UploadService.from_config(
        UploadServiceConfig(),
        storage=storage,
        unit_of_work_factory=uow_factory,
        mutations=ArtifactMutations(),
        artifact_types={
            (spec.key.id, spec.key.schema_version): spec
            for spec in BUILTIN_FILE_FORMATS
        },
        extension_claims=build_extension_table(
            (spec.key, spec.extensions) for spec in BUILTIN_FILE_FORMATS
        ),
        bucket="upload-tests",
        storage_backend="local",
        stale_temp_cleanup=storage,
    )
    payload = b"\x89PNG\r\n\x1a\nstaged payload"
    target = await service.create_upload(
        workspace_id=WORKSPACE_ONE,
        created_by_user_id=None,
        filename="page.png",
        byte_size=len(payload),
    )
    await service.receive_content(
        workspace_id=WORKSPACE_ONE,
        upload_id=target.upload_id,
        stream=BytesIO(payload),
    )

    # Both completions must see PENDING. Pause the first before its write so
    # the second commits READY and the first must roll back a staged artifact.
    inspecting = asyncio.Event()
    committed = asyncio.Event()
    stat = LocalFileObjectStore.stat

    async def pause_first_inspection(
        store: LocalFileObjectStore, bucket: str, path: str
    ) -> StoredObjectInfo | None:
        if not inspecting.is_set():
            inspecting.set()
            await committed.wait()
        return await stat(store, bucket, path)

    monkeypatch.setattr(LocalFileObjectStore, "stat", pause_first_inspection)
    async with asyncio.TaskGroup() as group:
        losing = group.create_task(
            service.complete_upload(
                workspace_id=WORKSPACE_ONE, upload_id=target.upload_id
            )
        )
        await inspecting.wait()
        winner = await service.complete_upload(
            workspace_id=WORKSPACE_ONE, upload_id=target.upload_id
        )
        committed.set()

    retried = losing.result()
    assert retried.upload.status is UploadStatus.READY
    assert retried.upload.artifact_id == winner.upload.artifact_id
    assert retried.upload.sha256 == winner.upload.sha256
    assert retried.artifact_type == winner.artifact_type
    assert retried.artifact_type is not None
    async with uow_factory() as uow:
        [artifact] = await uow.artifacts.list_by_type(
            WORKSPACE_ONE, retried.artifact_type
        )
        assert artifact.id == winner.upload.artifact_id
        assert artifact.sha256 == winner.upload.sha256


async def test_two_registrations_that_inspect_the_same_object_create_one_row(
    database: Database, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    storage = LocalFileObjectStore(tmp_path / "objects")
    bucket, key = "upload-tests", "objects/one.png"
    _ = await storage.save(
        SaveFileCommand(
            bucket=bucket,
            path=key,
            stream=BytesIO(b"\x89PNG\r\n\x1a\npage"),
            content_type="image/png",
            metadata={},
        )
    )
    inspecting = asyncio.Barrier(2)
    stat = LocalFileObjectStore.stat

    async def synchronize_inspection(
        store: LocalFileObjectStore, bucket: str, path: str
    ) -> StoredObjectInfo | None:
        _ = await inspecting.wait()
        return await stat(store, bucket, path)

    monkeypatch.setattr(LocalFileObjectStore, "stat", synchronize_inspection)

    async def register() -> bool:
        try:
            _ = await register_stored(
                mutations=ArtifactMutations(),
                uow_factory=lambda: SqlAlchemyUnitOfWork(database.sessions),
                storage=storage,
                storage_backend="local",
                bucket=bucket,
                artifact_types={
                    (spec.key.id, spec.key.schema_version): spec
                    for spec in BUILTIN_FILE_FORMATS
                },
                extension_claims=build_extension_table(
                    (spec.key, spec.extensions) for spec in BUILTIN_FILE_FORMATS
                ),
                workspace="one",
                object_key=key,
                filename="one.png",
            )
        except RegisterStoredArtifactError as exc:
            assert "already registered" in str(exc)
            return False
        return True

    assert sorted(await asyncio.gather(register(), register())) == [False, True]
    async with SqlAlchemyUnitOfWork(database.sessions) as uow:
        [row] = await uow.artifacts.list_library(WORKSPACE_ONE)
        assert row.object_key == key
