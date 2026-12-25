"""Tests for registering pre-stored objects as Workspace Library artifacts."""

from __future__ import annotations

import asyncio
import hashlib
import json
from io import BytesIO
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from grafy_api.features.artifacts.content import ArtifactContentService
from grafy_api.features.artifacts.mutations import ArtifactMutations
from grafy_api.features.uploads.errors import (
    FileFormatMismatchError,
    RegisterStoredArtifactError,
)
from grafy_api.features.uploads.register_stored import register_stored
from grafy_api.features.library.service import LibraryService
from grafy_api.register_stored_artifact import main
from grafy_api.shared.settings import Settings
from grafy_core.domain.identity import Workspace, WorkspaceKind
from grafy_core.contracts.files import BUILTIN_FILE_FORMATS, build_extension_table
from grafy_core.ports.storage import SaveFileCommand
from grafy_persistence.database import create_database
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork
from grafy_shared.config import AppConfig, StorageConfig
from grafy_storage import LocalFileObjectStore
from grafy_testkit.geopackage import write_geopackage
from grafy_testkit.identity import WORKSPACE_ID, create_schema
from pydantic import SecretStr

BUCKET = "workbench-artifacts"
BIGTIFF_LE_BYTES = b"II+\x00" + b"\x08\x00\x00\x00" + b"\x00" * 64
PNG_BYTES = b"\x89PNG\r\n\x1a\nfake-png"
ARTIFACT_TYPES = {
    (spec.key.id, spec.key.schema_version): spec for spec in BUILTIN_FILE_FORMATS
}
EXTENSION_CLAIMS = build_extension_table(
    (spec.key, spec.extensions) for spec in BUILTIN_FILE_FORMATS
)


async def _prepare_db(tmp_path: Path) -> str:
    db_path = tmp_path / "register.sqlite3"
    database_url = f"sqlite+aiosqlite:///{db_path}"
    await create_schema(database_url)
    return database_url


async def _seed_object(storage: LocalFileObjectStore, key: str, payload: bytes) -> str:
    await storage.save(
        SaveFileCommand(
            bucket=BUCKET,
            path=key,
            stream=BytesIO(payload),
            content_type="application/octet-stream",
            metadata={},
        )
    )
    return hashlib.sha256(payload).hexdigest()


async def test_register_bigtiff_by_slug_appears_in_library_and_deletes_cleanly(
    tmp_path: Path,
) -> None:
    database_url = await _prepare_db(tmp_path)
    storage = LocalFileObjectStore(tmp_path / "objects")
    object_key = "objects/team/Schubert_Trojwiorstowka_1860-1900_126k_COG.tif"
    expected_sha256 = await _seed_object(storage, object_key, BIGTIFF_LE_BYTES)

    database = create_database(database_url)
    try:

        def uow_factory() -> SqlAlchemyUnitOfWork:
            return SqlAlchemyUnitOfWork(database.sessions, cleanups=database.cleanups)

        registered = await register_stored(
            mutations=ArtifactMutations(),
            uow_factory=uow_factory,
            storage=storage,
            storage_backend="local",
            bucket=BUCKET,
            artifact_types=ARTIFACT_TYPES,
            extension_claims=EXTENSION_CLAIMS,
            workspace="team",
            object_key=object_key,
            filename="Schubert_Trojwiorstowka_1860-1900_126k_COG.tif",
            expected_sha256=expected_sha256.upper(),
        )

        assert registered.dry_run is False
        assert registered.artifact_id is not None
        assert registered.workspace_id == WORKSPACE_ID
        assert registered.workspace_slug == "team"
        assert registered.artifact_type == "file.tiff"
        assert registered.schema_version == 1
        assert registered.content_type == "image/tiff"
        assert registered.byte_size == len(BIGTIFF_LE_BYTES)
        assert registered.sha256 == expected_sha256
        assert (
            registered.library_name == "Schubert_Trojwiorstowka_1860-1900_126k_COG.tif"
        )

        async with uow_factory() as uow:
            stored_artifact = await uow.artifacts.get(
                WORKSPACE_ID, registered.artifact_id
            )
            assert stored_artifact is not None
            assert stored_artifact.artifact_type == "file.tiff"
            assert stored_artifact.content_type == "image/tiff"
            assert stored_artifact.library_provenance is not None
            assert stored_artifact.library_provenance.source == "upload"
            assert stored_artifact.library_name is None
            assert stored_artifact.metadata["original_filename"] == (
                "Schubert_Trojwiorstowka_1860-1900_126k_COG.tif"
            )

        library = LibraryService(
            uow_factory(),
            ArtifactContentService(uow_factory(), storage),
            ARTIFACT_TYPES,
            artifact_removal=ArtifactMutations(),
            storage=storage,
        )
        items = await library.list_items(WORKSPACE_ID)
        assert [item.artifact.artifact_id for item in items] == [registered.artifact_id]
        assert items[0].provenance.source == "upload"
        assert items[0].provenance.original_filename == (
            "Schubert_Trojwiorstowka_1860-1900_126k_COG.tif"
        )
        assert items[0].name == "TIFF image"

        # Reverse state: deleting the Library item removes the row and its Library
        # entry and leaves the object as it was before it was registered. Another
        # registration or a digest-addressed writer can name a registered key at
        # any moment, so its bytes are never deleted online.
        await library.delete_artifact(
            workspace_id=WORKSPACE_ID,
            artifact_id=registered.artifact_id,
        )
        assert await library.list_items(WORKSPACE_ID) == []
        async with uow_factory() as uow:
            assert await uow.artifacts.get(WORKSPACE_ID, registered.artifact_id) is None
        assert await storage.stat(BUCKET, object_key) is not None

        again = await register_stored(
            mutations=ArtifactMutations(),
            uow_factory=uow_factory,
            storage=storage,
            storage_backend="local",
            bucket=BUCKET,
            artifact_types=ARTIFACT_TYPES,
            extension_claims=EXTENSION_CLAIMS,
            workspace="team",
            object_key=object_key,
            filename="Schubert_Trojwiorstowka_1860-1900_126k_COG.tif",
            expected_sha256=expected_sha256,
        )
        assert again.artifact_id is not None
        assert again.artifact_id != registered.artifact_id
        items = await library.list_items(WORKSPACE_ID)
        assert [item.artifact.artifact_id for item in items] == [again.artifact_id]
    finally:
        await database.dispose()


async def test_register_geopackage_records_its_type_and_media_type(
    tmp_path: Path,
) -> None:
    database_url = await _prepare_db(tmp_path)
    storage = LocalFileObjectStore(tmp_path / "objects")
    object_key = "objects/team/parcels.gpkg"
    payload = write_geopackage(tmp_path / "parcels.gpkg").read_bytes()
    await _seed_object(storage, object_key, payload)

    database = create_database(database_url)
    try:

        def uow_factory() -> SqlAlchemyUnitOfWork:
            return SqlAlchemyUnitOfWork(database.sessions, cleanups=database.cleanups)

        registered = await register_stored(
            mutations=ArtifactMutations(),
            uow_factory=uow_factory,
            storage=storage,
            storage_backend="local",
            bucket=BUCKET,
            artifact_types=ARTIFACT_TYPES,
            extension_claims=EXTENSION_CLAIMS,
            workspace="team",
            object_key=object_key,
            filename="parcels.gpkg",
        )

        assert registered.artifact_type == "file.gpkg"
        assert registered.content_type == "application/geopackage+sqlite3"
    finally:
        await database.dispose()


async def test_register_by_uuid_with_custom_library_name_and_workspace_slug_lookup(
    tmp_path: Path,
) -> None:
    database_url = await _prepare_db(tmp_path)
    storage = LocalFileObjectStore(tmp_path / "objects")
    object_key = "objects/ihpan/map.tif"
    await _seed_object(storage, object_key, BIGTIFF_LE_BYTES)

    ihpan_id = uuid4()
    database = create_database(database_url)
    try:

        def uow_factory() -> SqlAlchemyUnitOfWork:
            return SqlAlchemyUnitOfWork(database.sessions, cleanups=database.cleanups)

        async with uow_factory() as uow:
            await uow.identity.add_workspace(
                Workspace(
                    id=ihpan_id,
                    slug="ihpan",
                    name="IH PAN",
                    kind=WorkspaceKind.SHARED,
                )
            )
            await uow.commit()

        async with uow_factory() as uow:
            found = await uow.identity.get_workspace_by_slug("ihpan")
            missing = await uow.identity.get_workspace_by_slug("missing-slug")
            assert found is not None
            assert found.id == ihpan_id
            assert missing is None

        registered = await register_stored(
            mutations=ArtifactMutations(),
            uow_factory=uow_factory,
            storage=storage,
            storage_backend="local",
            bucket=BUCKET,
            artifact_types=ARTIFACT_TYPES,
            extension_claims=EXTENSION_CLAIMS,
            workspace=str(ihpan_id),
            object_key=object_key,
            filename="Schubert.tif",
            library_name="Schubert Trojwiorstowka 126k",
        )

        assert registered.artifact_id is not None
        assert registered.workspace_id == ihpan_id
        assert registered.workspace_slug == "ihpan"
        assert registered.library_name == "Schubert Trojwiorstowka 126k"

        async with uow_factory() as uow:
            artifact = await uow.artifacts.get(ihpan_id, registered.artifact_id)
            assert artifact is not None
            assert artifact.library_name == "Schubert Trojwiorstowka 126k"
            assert artifact.metadata["original_filename"] == "Schubert.tif"
    finally:
        await database.dispose()


async def test_dry_run_validates_without_persisting_artifact(tmp_path: Path) -> None:
    database_url = await _prepare_db(tmp_path)
    storage = LocalFileObjectStore(tmp_path / "objects")
    object_key = "objects/team/dry-run.tif"
    expected_sha256 = await _seed_object(storage, object_key, BIGTIFF_LE_BYTES)

    database = create_database(database_url)
    try:

        def uow_factory() -> SqlAlchemyUnitOfWork:
            return SqlAlchemyUnitOfWork(database.sessions, cleanups=database.cleanups)

        result = await register_stored(
            mutations=ArtifactMutations(),
            uow_factory=uow_factory,
            storage=storage,
            storage_backend="local",
            bucket=BUCKET,
            artifact_types=ARTIFACT_TYPES,
            extension_claims=EXTENSION_CLAIMS,
            workspace="team",
            object_key=object_key,
            filename="dry-run.tif",
            dry_run=True,
        )

        assert result.dry_run is True
        assert result.artifact_id is None
        assert result.sha256 == expected_sha256

        async with uow_factory() as uow:
            assert await uow.artifacts.list_library(WORKSPACE_ID) == []
    finally:
        await database.dispose()


async def test_register_rejects_duplicate_and_validation_errors(
    tmp_path: Path,
) -> None:
    database_url = await _prepare_db(tmp_path)
    storage = LocalFileObjectStore(tmp_path / "objects")
    object_key = "objects/team/map.tif"
    await _seed_object(storage, object_key, BIGTIFF_LE_BYTES)
    await _seed_object(storage, "objects/team/empty.tif", b"")
    await _seed_object(storage, "objects/team/wrong-magic.tif", PNG_BYTES)

    database = create_database(database_url)
    try:

        def uow_factory() -> SqlAlchemyUnitOfWork:
            return SqlAlchemyUnitOfWork(database.sessions, cleanups=database.cleanups)

        with pytest.raises(RegisterStoredArtifactError, match="not allowed"):
            await register_stored(
                mutations=ArtifactMutations(),
                uow_factory=uow_factory,
                storage=storage,
                storage_backend="local",
                bucket=BUCKET,
                artifact_types=ARTIFACT_TYPES,
                extension_claims=EXTENSION_CLAIMS,
                workspace="team",
                object_key="../escape.tif",
                filename="escape.tif",
            )

        with pytest.raises(RegisterStoredArtifactError, match="directory separators"):
            await register_stored(
                mutations=ArtifactMutations(),
                uow_factory=uow_factory,
                storage=storage,
                storage_backend="local",
                bucket=BUCKET,
                artifact_types=ARTIFACT_TYPES,
                extension_claims=EXTENSION_CLAIMS,
                workspace="team",
                object_key=object_key,
                filename="subdir/map.tif",
            )

        with pytest.raises(RegisterStoredArtifactError, match="64-character"):
            await register_stored(
                mutations=ArtifactMutations(),
                uow_factory=uow_factory,
                storage=storage,
                storage_backend="local",
                bucket=BUCKET,
                artifact_types=ARTIFACT_TYPES,
                extension_claims=EXTENSION_CLAIMS,
                workspace="team",
                object_key=object_key,
                filename="map.tif",
                expected_sha256="not-a-sha",
            )

        with pytest.raises(RegisterStoredArtifactError, match="Workspace not found"):
            await register_stored(
                mutations=ArtifactMutations(),
                uow_factory=uow_factory,
                storage=storage,
                storage_backend="local",
                bucket=BUCKET,
                artifact_types=ARTIFACT_TYPES,
                extension_claims=EXTENSION_CLAIMS,
                workspace="does-not-exist",
                object_key=object_key,
                filename="map.tif",
            )

        with pytest.raises(RegisterStoredArtifactError, match="does not exist"):
            await register_stored(
                mutations=ArtifactMutations(),
                uow_factory=uow_factory,
                storage=storage,
                storage_backend="local",
                bucket=BUCKET,
                artifact_types=ARTIFACT_TYPES,
                extension_claims=EXTENSION_CLAIMS,
                workspace="team",
                object_key="objects/team/missing.tif",
                filename="missing.tif",
            )

        with pytest.raises(RegisterStoredArtifactError, match="is empty"):
            await register_stored(
                mutations=ArtifactMutations(),
                uow_factory=uow_factory,
                storage=storage,
                storage_backend="local",
                bucket=BUCKET,
                artifact_types=ARTIFACT_TYPES,
                extension_claims=EXTENSION_CLAIMS,
                workspace="team",
                object_key="objects/team/empty.tif",
                filename="empty.tif",
            )

        with pytest.raises(FileFormatMismatchError):
            await register_stored(
                mutations=ArtifactMutations(),
                uow_factory=uow_factory,
                storage=storage,
                storage_backend="local",
                bucket=BUCKET,
                artifact_types=ARTIFACT_TYPES,
                extension_claims=EXTENSION_CLAIMS,
                workspace="team",
                object_key="objects/team/wrong-magic.tif",
                filename="wrong-magic.tif",
            )

        with pytest.raises(RegisterStoredArtifactError, match="SHA-256 mismatch"):
            await register_stored(
                mutations=ArtifactMutations(),
                uow_factory=uow_factory,
                storage=storage,
                storage_backend="local",
                bucket=BUCKET,
                artifact_types=ARTIFACT_TYPES,
                extension_claims=EXTENSION_CLAIMS,
                workspace="team",
                object_key=object_key,
                filename="map.tif",
                expected_sha256="0" * 64,
            )

        first = await register_stored(
            mutations=ArtifactMutations(),
            uow_factory=uow_factory,
            storage=storage,
            storage_backend="local",
            bucket=BUCKET,
            artifact_types=ARTIFACT_TYPES,
            extension_claims=EXTENSION_CLAIMS,
            workspace="team",
            object_key=object_key,
            filename="map.tif",
        )
        assert first.artifact_id is not None

        with pytest.raises(RegisterStoredArtifactError, match="already registered"):
            await register_stored(
                mutations=ArtifactMutations(),
                uow_factory=uow_factory,
                storage=storage,
                storage_backend="local",
                bucket=BUCKET,
                artifact_types=ARTIFACT_TYPES,
                extension_claims=EXTENSION_CLAIMS,
                workspace="team",
                object_key=object_key,
                filename="map.tif",
            )
    finally:
        await database.dispose()


@pytest.mark.parametrize(
    "object_key",
    [
        f"objects/{uuid4()}",
        f"Objects/{str(uuid4()).upper()}",
        f"objects/{uuid4().hex}",
    ],
    ids=["canonical", "other-case", "undashed"],
)
async def test_register_refuses_an_upload_object_key(
    tmp_path: Path, object_key: str
) -> None:
    database_url = await _prepare_db(tmp_path)
    storage = LocalFileObjectStore(tmp_path / "objects")
    await _seed_object(storage, object_key, BIGTIFF_LE_BYTES)

    database = create_database(database_url)
    try:

        def uow_factory() -> SqlAlchemyUnitOfWork:
            return SqlAlchemyUnitOfWork(database.sessions, cleanups=database.cleanups)

        with pytest.raises(RegisterStoredArtifactError, match="reserved for uploads"):
            await register_stored(
                mutations=ArtifactMutations(),
                uow_factory=uow_factory,
                storage=storage,
                storage_backend="local",
                bucket=BUCKET,
                artifact_types=ARTIFACT_TYPES,
                extension_claims=EXTENSION_CLAIMS,
                workspace="team",
                object_key=object_key,
                filename="map.tif",
            )
        async with uow_factory() as uow:
            assert await uow.artifacts.list_library(WORKSPACE_ID) == []
        assert await storage.stat(BUCKET, object_key) is not None
    finally:
        await database.dispose()


async def test_cli_registers_stored_artifact_and_emits_json(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    database_url = await _prepare_db(tmp_path)
    workspace_dir = tmp_path / "workspace"
    storage_root = workspace_dir / "objects"
    storage = LocalFileObjectStore(storage_root)
    object_key = "objects/team/cli-map.tif"
    expected_sha256 = await _seed_object(storage, object_key, BIGTIFF_LE_BYTES)

    settings = Settings(
        app=AppConfig(
            workspace=workspace_dir,
            database_url=SecretStr(database_url),
        ),
        storage=StorageConfig(
            storage_backend="local",
            storage_bucket=BUCKET,
        ),
    )
    monkeypatch.setattr(
        "grafy_api.register_stored_artifact.get_settings", lambda: settings
    )
    exit_code = await asyncio.to_thread(
        main,
        [
            "--workspace",
            "team",
            "--object-key",
            object_key,
            "--filename",
            "cli-map.tif",
            "--expected-sha256",
            expected_sha256,
        ],
    )

    assert exit_code == 0
    payload = json.loads(capsys.readouterr().out)
    assert UUID(payload["artifact_id"])
    assert payload["workspace_slug"] == "team"
    assert payload["artifact_type"] == "file.tiff@1"
    assert payload["content_type"] == "image/tiff"
    assert payload["sha256"] == expected_sha256
    assert payload["dry_run"] is False
