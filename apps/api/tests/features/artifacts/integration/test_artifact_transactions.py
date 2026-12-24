"""Artifact writes keep file storage out of their transactions and leave commits to owners.

Every unit of work here is marked active for `GuardedStorage`, which fails any file
storage call made while one is open. Runs against SQLite and, when
``GRAFY_TEST_POSTGRES_URL`` names an empty disposable database, against PostgreSQL in a
per-test schema.
"""

import asyncio
import math
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import AbstractAsyncContextManager
from contextvars import ContextVar
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import TracebackType
from typing import Self, override
from uuid import UUID, uuid4

import pytest
from grafy_api.features.agents.tool_arguments import ContentAddressedArguments
from grafy_api.features.artifacts.authoring import ArtifactAuthoringService
from grafy_api.features.artifacts.content import ArtifactContentService
from grafy_api.features.artifacts.contracts import ReleasedObject
from grafy_api.features.artifacts.geo.raster_masks import (
    RasterMaskCache,
    load_mask_layers,
)
from grafy_api.features.artifacts.mutations import ArtifactMutations
from grafy_api.features.artifacts.tool_arguments import store_tool_argument
from grafy_core.artifacts import (
    ArtifactObject,
    ArtifactTypeSpec,
    JsonObject,
    artifact_id,
)
from grafy_core.contracts.artifacts import TEXT_VALUE
from grafy_core.domain.errors import NotFoundError, ObjectAlreadyExistsError
from grafy_core.domain.uploads import Upload
from grafy_core.nodes.context import UserFacingNodeError
from grafy_core.ports.artifacts import ArtifactRepositoryPort
from grafy_core.ports.storage import FileStoragePort, SaveFileCommand, StoredFile
from grafy_core.ports.uploads import UploadRepositoryPort, UploadUnitOfWorkPort
from grafy_core.raster.transforms import RasterMask
from grafy_core.runtime.artifact_values import ArtifactValues, encode_inline_payload
from grafy_core.spatial.artifacts import (
    FEATURE_COLLECTION_ARTIFACT,
    GEO_FEATURE_COLLECTION,
)
from grafy_persistence.database import Database
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork
from grafy_plugin_gis.raster.mask import SHAPELY_RASTER_MASK_COMPILER
from grafy_storage import LocalFileObjectStore
from grafy_testkit.fakes.transactions import GuardedStorage, guarded_uow
from grafy_testkit.persistence.database import WORKSPACE_ONE, WORKSPACE_TWO
from grafy_testkit.persistence.database import database as _base_database_fixture
from grafy_workbench.catalog import build_builtin_registry

base_database = _base_database_fixture

BUCKET = "artifacts"
AUTHOR = UUID("00000000-0000-0000-0000-0000000000a1")
SQUARE: JsonObject = {
    "features": [
        {
            "type": "Feature",
            "geometry": {
                "type": "Polygon",
                "coordinates": [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]],
            },
            "properties": {"name": "square"},
        }
    ],
    "source_name": "Mask",
    "bounds": [0, 0, 1, 1],
}


class CommitFailedError(RuntimeError):
    pass


class GuardedUnitOfWork(UploadUnitOfWorkPort):
    """A unit of work that `GuardedStorage` sees as active, and whose commit can fail."""

    def __init__(self, inner: UploadUnitOfWorkPort) -> None:
        self._inner = inner
        self._guard: ContextVar[
            AbstractAsyncContextManager[UploadUnitOfWorkPort] | None
        ] = ContextVar("guarded_unit_of_work", default=None)
        self.commits = 0
        self.failing_commits = 0

    @property
    @override
    def artifacts(self) -> ArtifactRepositoryPort:
        return self._inner.artifacts

    @property
    @override
    def uploads(self) -> UploadRepositoryPort:
        return self._inner.uploads

    @override
    async def __aenter__(self) -> Self:
        guard = guarded_uow(self._inner)
        _ = await guard.__aenter__()
        self._guard.set(guard)
        return self

    @override
    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        traceback: TracebackType | None,
    ) -> None:
        guard = self._guard.get()
        assert guard is not None
        self._guard.set(None)
        _ = await guard.__aexit__(exc_type, exc, traceback)

    @override
    async def commit(self) -> None:
        if self.failing_commits > 0:
            self.failing_commits -= 1
            raise CommitFailedError("commit failed")
        await self._inner.commit()
        self.commits += 1

    @override
    async def rollback(self) -> None:
        await self._inner.rollback()


class SaveHookStorage(GuardedStorage):
    """Guarded storage that runs a callback after each save, outside any unit of work."""

    def __init__(self, delegate: FileStoragePort) -> None:
        super().__init__(delegate)
        self.after_save: Callable[[], Awaitable[None]] | None = None

    @override
    async def save(self, command: SaveFileCommand) -> StoredFile:
        stored = await super().save(command)
        if self.after_save is not None:
            await self.after_save()
        return stored


@pytest.fixture
async def database(base_database: Database) -> AsyncIterator[Database]:
    yield base_database


@pytest.fixture
def units(database: Database) -> GuardedUnitOfWork:
    return GuardedUnitOfWork(SqlAlchemyUnitOfWork(database.sessions))


@pytest.fixture
def storage(tmp_path: Path) -> SaveHookStorage:
    return SaveHookStorage(LocalFileObjectStore(tmp_path / "objects"))


def authoring(
    units: GuardedUnitOfWork, storage: FileStoragePort
) -> ArtifactAuthoringService:
    specs: dict[tuple[str, int], ArtifactTypeSpec] = {
        (spec.key.id, spec.key.schema_version): spec
        for spec in (GEO_FEATURE_COLLECTION, TEXT_VALUE)
    }
    values = ArtifactValues(
        (FEATURE_COLLECTION_ARTIFACT,),
        uow=units,
        storage=storage,
        bucket=BUCKET,
        storage_backend="local",
    )
    return ArtifactAuthoringService(
        units, storage, specs, values, bucket=BUCKET, storage_backend="local"
    )


def text_artifact(value: str = "source") -> ArtifactObject:
    encoded = encode_inline_payload({"value": value})
    return ArtifactObject(
        workspace_id=WORKSPACE_ONE,
        artifact_type=TEXT_VALUE.key.id,
        schema_version=TEXT_VALUE.key.schema_version,
        content_type="application/json",
        storage_backend="inline",
        inline_payload=encoded.inline_payload,
        byte_size=encoded.byte_size,
        sha256=encoded.sha256,
    )


async def commit_artifact(units: GuardedUnitOfWork, artifact: ArtifactObject) -> None:
    async with units as uow:
        await uow.artifacts.add(artifact)
        await uow.commit()


async def stored_ids(units: GuardedUnitOfWork, *ids: UUID) -> set[UUID]:
    async with units as uow:
        return set(await uow.artifacts.get_many(WORKSPACE_ONE, ids))


async def test_authored_files_are_written_before_the_transaction_opens(
    units: GuardedUnitOfWork, storage: SaveHookStorage
) -> None:
    source = text_artifact()
    await commit_artifact(units, source)

    artifact, created_at = await authoring(units, storage).create(
        WORKSPACE_ONE,
        artifact_type=GEO_FEATURE_COLLECTION.key.id,
        schema_version=GEO_FEATURE_COLLECTION.key.schema_version,
        payload=SQUARE,
        author_id=AUTHOR,
        authored_by="user",
        derived_from_artifact_id=source.id,
    )

    assert artifact.metadata["created_at"] == created_at.isoformat()
    assert artifact.bucket == BUCKET and artifact.object_key is not None
    assert await storage.stat(BUCKET, artifact.object_key) is not None
    assert await stored_ids(units, artifact.id) == {artifact.id}


async def test_a_reference_deleted_while_files_are_written_is_refused(
    units: GuardedUnitOfWork, storage: SaveHookStorage
) -> None:
    source = text_artifact()
    await commit_artifact(units, source)

    async def delete_source() -> None:
        storage.after_save = None
        async with units as uow:
            await uow.artifacts.remove(WORKSPACE_ONE, source)
            await uow.commit()

    storage.after_save = delete_source
    with pytest.raises(NotFoundError):
        _ = await authoring(units, storage).create(
            WORKSPACE_ONE,
            artifact_type=GEO_FEATURE_COLLECTION.key.id,
            schema_version=GEO_FEATURE_COLLECTION.key.schema_version,
            payload=SQUARE,
            author_id=AUTHOR,
            authored_by="user",
            derived_from_artifact_id=source.id,
        )

    async with units as uow:
        assert (
            await uow.artifacts.list_by_type(WORKSPACE_ONE, GEO_FEATURE_COLLECTION.key)
            == []
        )


async def test_a_missing_reference_stores_no_files(
    units: GuardedUnitOfWork, storage: SaveHookStorage
) -> None:
    saves: list[None] = []

    async def count_save() -> None:
        saves.append(None)

    storage.after_save = count_save
    with pytest.raises(NotFoundError):
        _ = await authoring(units, storage).create(
            WORKSPACE_ONE,
            artifact_type=GEO_FEATURE_COLLECTION.key.id,
            schema_version=GEO_FEATURE_COLLECTION.key.schema_version,
            payload=SQUARE,
            author_id=AUTHOR,
            authored_by="user",
            derived_from_artifact_id=UUID(int=404),
        )
    assert saves == []


async def test_a_failed_commit_appends_nothing_and_the_artifact_can_be_appended_again(
    units: GuardedUnitOfWork, storage: SaveHookStorage
) -> None:
    service = authoring(units, storage)
    units.failing_commits = 1
    with pytest.raises(CommitFailedError):
        _ = await service.create(
            WORKSPACE_ONE,
            artifact_type=GEO_FEATURE_COLLECTION.key.id,
            schema_version=GEO_FEATURE_COLLECTION.key.schema_version,
            payload=SQUARE,
            author_id=AUTHOR,
            authored_by="agent",
        )
    async with units as uow:
        assert (
            await uow.artifacts.list_by_type(WORKSPACE_ONE, GEO_FEATURE_COLLECTION.key)
            == []
        )

    prepared = await service.prepare(
        WORKSPACE_ONE,
        artifact_type=GEO_FEATURE_COLLECTION.key.id,
        schema_version=GEO_FEATURE_COLLECTION.key.schema_version,
        payload=SQUARE,
        author_id=AUTHOR,
        authored_by="agent",
    )
    object_key = prepared.artifact.object_key
    assert object_key is not None
    units.failing_commits = 1
    with pytest.raises(CommitFailedError):
        async with units as uow:
            _ = await service.append(uow, prepared)
            await uow.commit()
    # The digest-addressed files stay: another artifact could point at them.
    assert await storage.stat(BUCKET, object_key) is not None

    async with units as uow:
        appended = await service.append(uow, prepared)
        await uow.commit()
    assert await stored_ids(units, appended.id) == {appended.id}


async def test_append_joins_the_callers_transaction(
    units: GuardedUnitOfWork, storage: SaveHookStorage
) -> None:
    service = authoring(units, storage)
    prepared = await service.prepare(
        WORKSPACE_ONE,
        artifact_type=GEO_FEATURE_COLLECTION.key.id,
        schema_version=GEO_FEATURE_COLLECTION.key.schema_version,
        payload=SQUARE,
        author_id=AUTHOR,
        authored_by="user",
    )
    unrelated = text_artifact("unrelated")

    async with units as uow:
        await uow.artifacts.add(unrelated)
        _ = await service.append(uow, prepared)
    assert units.commits == 0
    assert await stored_ids(units, unrelated.id, prepared.artifact.id) == set()

    async with units as uow:
        await uow.artifacts.add(unrelated)
        _ = await service.append(uow, prepared)
        await uow.commit()
    assert await stored_ids(units, unrelated.id, prepared.artifact.id) == {
        unrelated.id,
        prepared.artifact.id,
    }


async def test_tool_arguments_are_committed_only_by_their_owner(
    units: GuardedUnitOfWork, storage: SaveHookStorage
) -> None:
    encoded = encode_inline_payload({"value": "kept out"})
    async with units as uow:
        dropped = await store_tool_argument(
            uow, WORKSPACE_ONE, TEXT_VALUE.key, encoded, written_by="test"
        )
    assert units.commits == 0
    assert await stored_ids(units, dropped.artifact_id) == set()

    service = authoring(units, storage)
    first = await service.tool_argument(
        WORKSPACE_ONE,
        artifact_type=TEXT_VALUE.key.id,
        schema_version=TEXT_VALUE.key.schema_version,
        payload={"value": "kept"},
    )
    again = await service.tool_argument(
        WORKSPACE_ONE,
        artifact_type=TEXT_VALUE.key.id,
        schema_version=TEXT_VALUE.key.schema_version,
        payload={"value": "kept"},
    )
    assert first == again
    assert units.commits == 2
    assert await stored_ids(units, first.artifact_id) == {first.artifact_id}


async def test_racing_agent_arguments_are_one_artifact(
    units: GuardedUnitOfWork,
) -> None:
    arguments = ContentAddressedArguments(
        store_argument=store_tool_argument,
        registry=build_builtin_registry(),
        unit_of_work_factory=lambda: units,
    )

    refs = await asyncio.gather(
        *(
            arguments.ref_for(
                workspace_id=WORKSPACE_ONE, key=TEXT_VALUE.key, value="shared"
            )
            for _ in range(4)
        )
    )

    assert all(ref == refs[0] for ref in refs)
    assert units.commits == 4
    async with units as uow:
        rows = await uow.artifacts.list_by_type(WORKSPACE_ONE, TEXT_VALUE.key)
    assert [row.id for row in rows] == [refs[0].artifact_id]


async def test_add_if_absent_beside_unrelated_pending_writes_and_rollback(
    units: GuardedUnitOfWork,
) -> None:
    mutations = ArtifactMutations()
    existing = text_artifact("existing")
    await commit_artifact(units, existing)

    collision = text_artifact("existing")
    collision.id = existing.id
    collision.metadata = {"written_by": "second"}
    unrelated = text_artifact("unrelated")
    async with units as uow:
        await mutations.add(uow, unrelated)
        kept = await mutations.add_if_absent(uow, collision)
        await uow.commit()
    assert kept.id == existing.id and kept.metadata == {}
    assert await stored_ids(units, unrelated.id) == {unrelated.id}

    fresh = text_artifact("fresh")
    async with units as uow:
        assert await mutations.add_if_absent(uow, fresh) is fresh
        await uow.rollback()
    assert await stored_ids(units, fresh.id) == set()


async def test_add_if_absent_refuses_an_id_another_workspace_holds(
    units: GuardedUnitOfWork,
) -> None:
    other = text_artifact()
    other.workspace_id = WORKSPACE_TWO
    await commit_artifact(units, other)

    mine = text_artifact()
    mine.id = other.id
    with pytest.raises(ObjectAlreadyExistsError):
        async with units as uow:
            _ = await ArtifactMutations().add_if_absent(uow, mine)


async def test_register_and_delete_report_what_the_stored_object_still_serves(
    units: GuardedUnitOfWork,
) -> None:
    mutations = ArtifactMutations()
    first = ArtifactObject(
        workspace_id=WORKSPACE_ONE,
        artifact_type="file.binary",
        schema_version=1,
        content_type="application/octet-stream",
        bucket=BUCKET,
        object_key="shared.bin",
        byte_size=4,
        sha256="b" * 64,
    )
    second = replace(first, id=artifact_id(), metadata={})
    async with units as uow:
        assert await mutations.register(uow, first)
        # The pending registration counts, though nothing is committed yet.
        assert not await mutations.register(uow, second)
        await uow.commit()
    await commit_artifact(units, second)

    async with units as uow:
        with pytest.raises(NotFoundError):
            _ = await mutations.delete(uow, WORKSPACE_TWO, first)
        assert await mutations.delete(uow, WORKSPACE_ONE, first) is None
    assert units.commits == 2
    assert await stored_ids(units, first.id) == {first.id}

    # The last row naming an object releases nothing unless an upload stored it:
    # a digest-addressed or registered object can gain a row after this commit.
    async with units as uow:
        assert await mutations.delete(uow, WORKSPACE_ONE, first) is None
        assert await mutations.delete(uow, WORKSPACE_ONE, second) is None
        await uow.commit()
    assert await stored_ids(units, first.id, second.id) == set()

    async with units as uow:
        with pytest.raises(NotFoundError):
            _ = await mutations.delete(uow, WORKSPACE_ONE, second)

    added_then_deleted = ArtifactObject(
        workspace_id=WORKSPACE_ONE,
        artifact_type="file.binary",
        schema_version=1,
        content_type="application/octet-stream",
        bucket=BUCKET,
        object_key="brief.bin",
        byte_size=4,
        sha256="b" * 64,
    )
    async with units as uow:
        await mutations.add(uow, added_then_deleted)
        assert await mutations.delete(uow, WORKSPACE_ONE, added_then_deleted) is None
        await uow.commit()
    assert await stored_ids(units, added_then_deleted.id) == set()


async def ready_upload(
    units: GuardedUnitOfWork,
    artifact: ArtifactObject,
    *,
    upload_id: UUID,
    object_key: str | None = None,
) -> None:
    upload = Upload(
        workspace_id=artifact.workspace_id,
        upload_id=upload_id,
        original_filename="scan.tif",
        bucket=BUCKET,
        object_key=object_key or f"objects/{upload_id}",
        expected_size=4,
    )
    async with units as uow:
        await uow.uploads.add(upload)
        await uow.commit()
    async with units as uow:
        finalized = await uow.uploads.finalize_if_pending(
            artifact.workspace_id,
            upload_id,
            actual_size=4,
            sha256="b" * 64,
            artifact_type=artifact.artifact_type,
            artifact_schema_version=artifact.schema_version,
            artifact_id=artifact.id,
            completed_at=datetime.now(UTC),
            not_older_than=datetime.now(UTC) - timedelta(hours=1),
        )
        assert finalized is not None
        await uow.commit()


async def test_only_an_uploads_own_object_is_released(
    units: GuardedUnitOfWork,
) -> None:
    mutations = ArtifactMutations()

    upload_id = uuid4()
    uploaded = ArtifactObject(
        workspace_id=WORKSPACE_ONE,
        artifact_type="file.binary",
        schema_version=1,
        content_type="application/octet-stream",
        bucket=BUCKET,
        object_key=f"objects/{upload_id}",
        byte_size=4,
        sha256="b" * 64,
    )
    await commit_artifact(units, uploaded)
    await ready_upload(units, uploaded, upload_id=upload_id)

    # The key has the upload form, but no upload row names this artifact.
    lookalike = replace(
        uploaded, id=artifact_id(), metadata={}, object_key=f"objects/{uuid4()}"
    )
    await commit_artifact(units, lookalike)

    # The upload row names this key, but it completed into another artifact.
    elsewhere_id = uuid4()
    elsewhere = replace(
        uploaded, id=artifact_id(), metadata={}, object_key=f"objects/{elsewhere_id}"
    )
    await commit_artifact(units, elsewhere)
    await ready_upload(units, uploaded, upload_id=elsewhere_id)

    # A pending upload has not stored anything for this artifact yet.
    pending_id = uuid4()
    pending = replace(
        uploaded, id=artifact_id(), metadata={}, object_key=f"objects/{pending_id}"
    )
    await commit_artifact(units, pending)
    async with units as uow:
        await uow.uploads.add(
            Upload(
                workspace_id=WORKSPACE_ONE,
                upload_id=pending_id,
                original_filename="scan.tif",
                bucket=BUCKET,
                object_key=f"objects/{pending_id}",
                expected_size=4,
            )
        )
        await uow.commit()

    async with units as uow:
        assert await mutations.delete(uow, WORKSPACE_ONE, lookalike) is None
        assert await mutations.delete(uow, WORKSPACE_ONE, elsewhere) is None
        assert await mutations.delete(uow, WORKSPACE_ONE, pending) is None
        assert await mutations.delete(uow, WORKSPACE_ONE, uploaded) == ReleasedObject(
            BUCKET, f"objects/{upload_id}"
        )
        await uow.commit()
    assert (
        await stored_ids(units, uploaded.id, lookalike.id, elsewhere.id, pending.id)
        == set()
    )


async def test_legacy_registration_in_another_workspace_keeps_upload_bytes(
    units: GuardedUnitOfWork,
) -> None:
    mutations = ArtifactMutations()
    upload_id = uuid4()
    uploaded = ArtifactObject(
        workspace_id=WORKSPACE_ONE,
        artifact_type="file.binary",
        schema_version=1,
        content_type="application/octet-stream",
        bucket=BUCKET,
        object_key=f"objects/{upload_id}",
        byte_size=4,
        sha256="b" * 64,
    )
    other = replace(
        uploaded,
        id=artifact_id(),
        metadata={},
        object_key=f"OBJECTS/{upload_id}",
        workspace_id=WORKSPACE_TWO,
    )
    await commit_artifact(units, uploaded)
    await ready_upload(units, uploaded, upload_id=upload_id)
    await commit_artifact(units, other)
    async with units as uow:
        assert await mutations.delete(uow, WORKSPACE_ONE, uploaded) is None
        await uow.commit()
    async with units as uow:
        assert await uow.artifacts.get(WORKSPACE_TWO, other.id) is not None


async def test_an_upload_object_another_row_still_names_is_kept(
    units: GuardedUnitOfWork,
) -> None:
    """A registration from before upload keys were refused keeps the bytes."""

    mutations = ArtifactMutations()
    upload_id = uuid4()
    uploaded = ArtifactObject(
        workspace_id=WORKSPACE_ONE,
        artifact_type="file.binary",
        schema_version=1,
        content_type="application/octet-stream",
        bucket=BUCKET,
        object_key=f"objects/{upload_id}",
        byte_size=4,
        sha256="b" * 64,
    )
    registered = replace(uploaded, id=artifact_id(), metadata={})
    await commit_artifact(units, uploaded)
    await commit_artifact(units, registered)
    await ready_upload(units, uploaded, upload_id=upload_id)

    async with units as uow:
        assert await mutations.delete(uow, WORKSPACE_ONE, uploaded) is None
        await uow.commit()
    assert await stored_ids(units, uploaded.id, registered.id) == {registered.id}


async def test_raster_masks_read_features_after_the_transaction_closes(
    units: GuardedUnitOfWork, storage: SaveHookStorage
) -> None:
    features, _ = await authoring(units, storage).create(
        WORKSPACE_ONE,
        artifact_type=GEO_FEATURE_COLLECTION.key.id,
        schema_version=GEO_FEATURE_COLLECTION.key.schema_version,
        payload=SQUARE,
        author_id=AUTHOR,
        authored_by="user",
    )
    masks = [RasterMask(features=features.ref())]

    layers = await load_mask_layers(units, storage, WORKSPACE_ONE, masks)
    assert [collection.source_name for collection, _ in layers] == ["Mask"]

    cache = RasterMaskCache(units, storage, SHAPELY_RASTER_MASK_COMPILER)
    compiled = await cache.geo_mask(workspace_id=WORKSPACE_ONE, masks=masks)
    clipped = compiled.clip_bounds_wgs84((0.5, 0.5, 2.0, 2.0))
    assert clipped is not None
    for actual, expected in zip(clipped, (0.5, 0.5, 1.0, 1.0), strict=True):
        assert math.isclose(actual, expected, abs_tol=1e-9)

    missing = RasterMask(
        features=features.ref().model_copy(update={"artifact_id": UUID(int=404)})
    )
    with pytest.raises(UserFacingNodeError, match="was not found"):
        _ = await load_mask_layers(units, storage, WORKSPACE_ONE, [missing])


async def test_prepared_inline_content_is_independent_of_the_callers_payload(
    units: GuardedUnitOfWork, storage: SaveHookStorage
) -> None:
    service = authoring(units, storage)
    payload: JsonObject = {"value": "original"}
    prepared = await service.prepare(
        WORKSPACE_ONE,
        artifact_type=TEXT_VALUE.key.id,
        schema_version=TEXT_VALUE.key.schema_version,
        payload=payload,
        author_id=AUTHOR,
        authored_by="user",
    )
    payload["value"] = "changed"
    async with units as uow:
        artifact = await service.append(uow, prepared)
        await uow.commit()
    assert artifact.inline_payload == {"value": "original"}
    assert artifact.sha256 == encode_inline_payload({"value": "original"}).sha256


async def test_batch_metadata_deduplicates_and_scopes_to_workspace(
    units: GuardedUnitOfWork, storage: SaveHookStorage
) -> None:
    own = text_artifact()
    other = ArtifactObject(
        workspace_id=WORKSPACE_TWO,
        artifact_type="file.binary",
        schema_version=1,
        content_type="application/octet-stream",
        bucket=BUCKET,
        object_key="foreign",
        byte_size=4,
        sha256="b" * 64,
    )
    await commit_artifact(units, own)
    await commit_artifact(units, other)
    content = ArtifactContentService(units, storage)
    assert await content.get_many(WORKSPACE_ONE, []) == {}
    batch = await content.get_many(
        WORKSPACE_ONE, [own.id, other.id, own.id, UUID(int=0)]
    )
    assert set(batch) == {own.id}
    assert batch[own.id].ref() == own.ref()
