import asyncio
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from typing import cast, override
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from grafy_api.bootstrap.workbench import build_workbench_components
from grafy_api.features.artifacts.mutations import ArtifactMutations
from grafy_api.features.uploads.contracts import UploadServiceConfig
from grafy_api.features.uploads.dependencies import upload_config, upload_service
from grafy_api.features.uploads.errors import (
    FileFormatMismatchError,
    UploadExpiredError,
    UploadNotFoundError,
    UploadStateError,
    UploadTransportUnsupportedError,
)
from grafy_api.features.uploads.service import UploadService
from grafy_api.shared.settings import STAGED_UPLOAD_HARD_MAX_BYTES, Settings
from grafy_client import wire
from grafy_client.errors import error_body
from grafy_core.artifacts import ArtifactObject, ArtifactTypeKey
from grafy_core.contracts.files import (
    BLOB_FILE,
    BUILTIN_FILE_FORMATS,
    build_extension_table,
)
from grafy_core.domain.uploads import Upload, UploadStatus
from grafy_core.ports.storage import (
    FileStreamProtocol,
    PresigningStorage,
    SaveFileCommand,
    StoredFile,
    StoredObjectInfo,
)
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_persistence.database import create_database
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork
from grafy_shared.config import AppConfig, UploadConfig
from grafy_storage import LocalFileObjectStore
from grafy_testkit.api.app import sdk_with_overrides
from grafy_testkit.api.sdk import TestSDK
from grafy_testkit.api.system_plugins import build_explicit_plugin_registry
from grafy_testkit.api.workbench import workbench_dependency_overrides
from grafy_testkit.geopackage import write_geopackage
from grafy_testkit.identity import TEST_USER_ID, WORKSPACE_ID, create_schema
from pydantic import SecretStr, ValidationError

PNG_BYTES = b"\x89PNG\r\n\x1a\nstaged payload"
BUCKET = "workbench-artifacts"
UPLOAD_FORMAT_TYPES = {
    (spec.key.id, spec.key.schema_version): spec for spec in BUILTIN_FILE_FORMATS
}
UPLOAD_EXTENSION_CLAIMS = build_extension_table(
    (spec.key, spec.extensions) for spec in BUILTIN_FILE_FORMATS
)


def _upload_service(
    tmp_path: Path,
    *,
    max_upload_bytes: int = STAGED_UPLOAD_HARD_MAX_BYTES,
    unit_of_work: InMemoryUnitOfWork | None = None,
    presigning: PresigningStorage | None = None,
) -> tuple[UploadService, InMemoryUnitOfWork, LocalFileObjectStore]:
    resolved_unit_of_work = unit_of_work or InMemoryUnitOfWork()
    storage = LocalFileObjectStore(tmp_path / "objects")
    service = UploadService.from_config(
        UploadServiceConfig(max_upload_bytes=max_upload_bytes),
        mutations=ArtifactMutations(),
        stale_temp_cleanup=storage,
        storage=storage,
        unit_of_work_factory=lambda: resolved_unit_of_work,
        artifact_types=UPLOAD_FORMAT_TYPES,
        extension_claims=UPLOAD_EXTENSION_CLAIMS,
        bucket=BUCKET,
        storage_backend="local",
        presigning=presigning,
    )
    return service, resolved_unit_of_work, storage


async def _complete_upload(
    service: UploadService,
    filename: str,
    content: bytes,
    *,
    content_type: str | None = None,
    workspace_id: UUID = WORKSPACE_ID,
) -> Upload:
    """Reserve, send, and complete one upload, returning its ready row."""

    target = await service.create_upload(
        workspace_id=workspace_id,
        created_by_user_id=TEST_USER_ID,
        filename=filename,
        byte_size=len(content),
        content_type=content_type,
    )
    await service.receive_content(
        workspace_id=workspace_id,
        upload_id=target.upload_id,
        stream=BytesIO(content),
    )
    result = await service.complete_upload(
        workspace_id=workspace_id,
        upload_id=target.upload_id,
    )
    return result.upload


async def _stored_files(root: Path) -> list[Path]:
    return [path for path in root.rglob("*") if path.is_file()]


async def _upload_row(
    unit_of_work: InMemoryUnitOfWork,
    upload_id: UUID,
    *,
    workspace_id: UUID = WORKSPACE_ID,
) -> Upload | None:
    async with unit_of_work as entered:
        return await entered.uploads.get(workspace_id, upload_id)


async def _uploads(
    unit_of_work: InMemoryUnitOfWork,
    workspace_id: UUID,
) -> list[Upload]:
    async with unit_of_work as entered:
        return await entered.uploads.list_for_workspace(workspace_id)


async def _artifacts(
    unit_of_work: InMemoryUnitOfWork,
    key: ArtifactTypeKey,
) -> list[ArtifactObject]:
    async with unit_of_work as entered:
        return await entered.artifacts.list_by_type(WORKSPACE_ID, key)


def test_staged_upload_settings_enforce_release_bounds() -> None:
    settings = Settings.model_validate({})

    assert settings.uploads.staged_upload_max_bytes == 64 * 1024 * 1024
    with pytest.raises(ValidationError):
        Settings(uploads=UploadConfig(staged_upload_max_bytes=1024 * 1024 - 1))
    with pytest.raises(ValidationError):
        Settings(
            uploads=UploadConfig(
                staged_upload_max_bytes=STAGED_UPLOAD_HARD_MAX_BYTES + 1
            )
        )


def test_an_operator_may_raise_the_staged_upload_limit_to_the_hard_ceiling() -> None:
    raised = Settings(
        uploads=UploadConfig(staged_upload_max_bytes=STAGED_UPLOAD_HARD_MAX_BYTES)
    )

    assert STAGED_UPLOAD_HARD_MAX_BYTES == 2 * 1024 * 1024 * 1024
    assert (
        UploadServiceConfig.from_settings(raised.uploads).max_upload_bytes
        == STAGED_UPLOAD_HARD_MAX_BYTES
    )


async def test_a_body_that_started_inside_the_target_lifetime_is_received(
    tmp_path: Path,
) -> None:
    """The target lifetime bounds when a PUT starts, not when its last byte lands.

    A large GeoTIFF can still be arriving after the 15-minute target expired; the
    route records when it began and the service judges the target at that moment.
    """

    service, uow, _ = _upload_service(tmp_path)
    created_at = datetime.now(UTC) - timedelta(minutes=20)
    record = Upload(
        workspace_id=WORKSPACE_ID,
        upload_id=uuid4(),
        original_filename="scan.png",
        bucket=BUCKET,
        object_key=f"objects/{uuid4()}",
        expected_size=len(PNG_BYTES),
        created_at=created_at,
    )
    async with uow as entered:
        await entered.uploads.add(record)
        await entered.commit()

    with pytest.raises(UploadExpiredError):
        await service.require_receivable(
            workspace_id=WORKSPACE_ID, upload_id=record.upload_id
        )
    with pytest.raises(UploadExpiredError):
        await service.receive_content(
            workspace_id=WORKSPACE_ID,
            upload_id=record.upload_id,
            stream=BytesIO(PNG_BYTES),
            started_at=created_at + timedelta(minutes=16),
        )
    await service.receive_content(
        workspace_id=WORKSPACE_ID,
        upload_id=record.upload_id,
        stream=BytesIO(PNG_BYTES),
        started_at=created_at + timedelta(minutes=14),
    )


def test_upload_service_config_rejects_limit_above_release_hard_max() -> None:
    with pytest.raises(ValidationError):
        _ = UploadServiceConfig(max_upload_bytes=STAGED_UPLOAD_HARD_MAX_BYTES + 1)


async def test_upload_at_exact_byte_limit_is_promoted(tmp_path: Path) -> None:
    service, uow, _ = _upload_service(tmp_path, max_upload_bytes=4)

    upload = await _complete_upload(service, "exact.bin", b"1234")

    assert upload.status is UploadStatus.READY
    assert upload.actual_size == 4
    assert upload.workspace_id == WORKSPACE_ID
    assert upload.created_by_user_id == TEST_USER_ID
    assert upload.original_filename == "exact.bin"

    uploads = await _uploads(uow, WORKSPACE_ID)

    assert uploads == [upload]


async def test_upload_rejects_bytes_that_outgrow_the_declared_size(
    tmp_path: Path,
) -> None:
    service, uow, _ = _upload_service(tmp_path)

    target = await service.create_upload(
        workspace_id=WORKSPACE_ID,
        created_by_user_id=TEST_USER_ID,
        filename="lied.bin",
        byte_size=2,
    )
    await service.receive_content(
        workspace_id=WORKSPACE_ID,
        upload_id=target.upload_id,
        stream=BytesIO(b"more than two bytes"),
    )

    with pytest.raises(UploadStateError, match="declared 2 bytes but"):
        await service.complete_upload(
            workspace_id=WORKSPACE_ID,
            upload_id=target.upload_id,
        )

    row = await _upload_row(uow, target.upload_id)
    assert row is not None
    assert row.status is UploadStatus.FAILED

    stored_artifacts = await _artifacts(uow, BLOB_FILE.key)

    assert stored_artifacts == []


async def test_upload_resolves_a_known_extension_case_insensitively(
    tmp_path: Path,
) -> None:
    service, uow, storage = _upload_service(tmp_path)

    upload = await _complete_upload(service, "Scan.PNG", PNG_BYTES)

    assert upload.artifact_type == "file.png"
    artifacts = await _artifacts(uow, ArtifactTypeKey("file.png", 1))
    assert len(artifacts) == 1
    artifact = artifacts[0]
    assert artifact.content_type == "image/png"
    assert artifact.byte_size == len(PNG_BYTES)
    assert artifact.sha256 == sha256(PNG_BYTES).hexdigest()
    assert artifact.metadata == {"original_filename": "Scan.PNG"}
    assert artifact.workspace_id == WORKSPACE_ID
    assert artifact.storage_backend == "local"
    assert artifact.bucket == BUCKET
    assert artifact.object_key is not None
    stored = await storage.stat(BUCKET, artifact.object_key)
    assert stored is not None
    assert stored.byte_size == len(PNG_BYTES)


async def test_object_key_is_server_chosen_and_ignores_the_filename(
    tmp_path: Path,
) -> None:
    service, uow, _ = _upload_service(tmp_path)

    upload = await _complete_upload(service, "../../etc/passwd.png", PNG_BYTES)

    assert upload.object_key == f"objects/{upload.upload_id}"
    assert "passwd" not in upload.object_key

    uploads = await _uploads(uow, WORKSPACE_ID)

    assert uploads == [upload]


async def test_upload_rejects_a_known_extension_whose_bytes_disagree(
    tmp_path: Path,
) -> None:
    service, uow, _ = _upload_service(tmp_path)

    target = await service.create_upload(
        workspace_id=WORKSPACE_ID,
        created_by_user_id=TEST_USER_ID,
        filename="scan.png",
        byte_size=len(b"not a png"),
    )
    await service.receive_content(
        workspace_id=WORKSPACE_ID,
        upload_id=target.upload_id,
        stream=BytesIO(b"not a png"),
    )
    with pytest.raises(FileFormatMismatchError) as raised:
        await service.complete_upload(
            workspace_id=WORKSPACE_ID,
            upload_id=target.upload_id,
        )

    assert str(raised.value) == (
        "'scan.png' does not look like a PNG file. "
        "Rename it or convert it, then try again."
    )

    stored_artifacts = await _artifacts(uow, ArtifactTypeKey("file.png", 1))

    assert stored_artifacts == []
    row = await _upload_row(uow, target.upload_id)
    assert row is not None
    assert row.status is UploadStatus.FAILED


@pytest.mark.parametrize("filename", ["parcels.gpkg", "PARCELS.GPKG"])
async def test_upload_stores_a_geopackage_with_its_media_type(
    tmp_path: Path,
    filename: str,
) -> None:
    service, uow, _ = _upload_service(tmp_path)
    content = write_geopackage(tmp_path / "source.gpkg").read_bytes()

    upload = await _complete_upload(service, filename, content)

    assert upload.artifact_type == "file.gpkg"
    artifacts = await _artifacts(uow, ArtifactTypeKey("file.gpkg", 1))
    assert [artifact.content_type for artifact in artifacts] == [
        "application/geopackage+sqlite3"
    ]


async def test_upload_rejects_another_applications_database_named_gpkg(
    tmp_path: Path,
) -> None:
    service, uow, _ = _upload_service(tmp_path)
    content = write_geopackage(
        tmp_path / "tiles.gpkg", application_id=b"MPBX"
    ).read_bytes()

    with pytest.raises(FileFormatMismatchError, match="does not look like a GPKG"):
        await _complete_upload(service, "tiles.gpkg", content)

    stored_artifacts = await _artifacts(uow, ArtifactTypeKey("file.gpkg", 1))
    assert stored_artifacts == []


@pytest.mark.parametrize("filename", ["notes.xyz", "README", ".gitignore"])
async def test_upload_stores_an_unclaimed_or_missing_extension_as_a_blob(
    tmp_path: Path,
    filename: str,
) -> None:
    service, uow, _ = _upload_service(tmp_path)

    upload = await _complete_upload(service, filename, b"opaque bytes")

    assert upload.artifact_type == BLOB_FILE.key.id
    artifacts = await _artifacts(uow, BLOB_FILE.key)
    assert [artifact.metadata for artifact in artifacts] == [
        {"original_filename": filename}
    ]


async def test_upload_confirms_a_json_extension_with_its_declared_rule(
    tmp_path: Path,
) -> None:
    service, uow, _ = _upload_service(tmp_path)
    key = ArtifactTypeKey("file.json", 1)

    accepted = await _complete_upload(service, "rows.json", b'[{"a": 1}]')
    assert accepted.artifact_type == key.id

    with pytest.raises(FileFormatMismatchError, match="does not look like a JSON"):
        await _complete_upload(service, "value.json", b"17")

    stored_artifacts = await _artifacts(uow, key)

    assert len(stored_artifacts) == 1


async def test_complete_requires_the_bytes_to_have_arrived(tmp_path: Path) -> None:
    service, uow, _ = _upload_service(tmp_path)

    target = await service.create_upload(
        workspace_id=WORKSPACE_ID,
        created_by_user_id=TEST_USER_ID,
        filename="page.png",
        byte_size=len(PNG_BYTES),
    )

    with pytest.raises(UploadStateError, match="has no stored bytes"):
        await service.complete_upload(
            workspace_id=WORKSPACE_ID,
            upload_id=target.upload_id,
        )

    row = await _upload_row(uow, target.upload_id)
    assert row is not None
    assert row.status is UploadStatus.FAILED


async def test_complete_retries_return_the_existing_ready_result(
    tmp_path: Path,
) -> None:
    service, _, _ = _upload_service(tmp_path)

    first = await _complete_upload(service, "page.png", PNG_BYTES)
    second = await service.complete_upload(
        workspace_id=WORKSPACE_ID,
        upload_id=first.upload_id,
    )

    assert second.upload.upload_id == first.upload_id
    assert second.upload.status is UploadStatus.READY
    assert second.upload.artifact_id == first.artifact_id
    assert second.artifact_type == ArtifactTypeKey("file.png", 1)


async def test_uploads_are_confined_to_their_workspace(tmp_path: Path) -> None:
    service, _, _ = _upload_service(tmp_path)
    other_workspace = uuid4()

    upload = await _complete_upload(service, "page.png", PNG_BYTES)

    with pytest.raises(UploadNotFoundError):
        await service.complete_upload(
            workspace_id=other_workspace,
            upload_id=upload.upload_id,
        )
    with pytest.raises(UploadNotFoundError):
        await service.receive_content(
            workspace_id=other_workspace,
            upload_id=upload.upload_id,
            stream=BytesIO(PNG_BYTES),
        )


async def test_cleanup_reclaims_abandoned_uploads_and_spares_promoted_ones(
    tmp_path: Path,
) -> None:
    service, uow, storage = _upload_service(tmp_path)

    promoted = await _complete_upload(service, "page.png", PNG_BYTES)
    abandon = await service.create_upload(
        workspace_id=WORKSPACE_ID,
        created_by_user_id=TEST_USER_ID,
        filename="abandoned.bin",
        byte_size=4,
    )
    await service.receive_content(
        workspace_id=WORKSPACE_ID,
        upload_id=abandon.upload_id,
        stream=BytesIO(b"data"),
    )

    discarded = await service.cleanup_abandoned(older_than=timedelta(0))

    assert discarded == 1

    remaining_upload = await _upload_row(uow, abandon.upload_id)
    remaining_object = await storage.stat(BUCKET, f"objects/{abandon.upload_id}")

    assert remaining_upload is None
    assert remaining_object is None
    remaining = await _stored_files(tmp_path / "objects")
    assert len(remaining) == 1
    assert promoted.object_key in str(remaining[0])
    surviving = await _upload_row(uow, promoted.upload_id)
    assert surviving is not None
    assert surviving.status is UploadStatus.READY


class FailingCompletionUnitOfWork(InMemoryUnitOfWork):
    """Fail the completion commit, then behave normally again."""

    def __init__(self) -> None:
        super().__init__()
        self._commits = 0

    @override
    async def commit(self) -> None:
        self._commits += 1
        if self._commits == 2:
            raise RuntimeError("completion commit failed")
        await super().commit()


async def test_a_failed_completion_leaves_the_upload_for_the_cleanup_sweep(
    tmp_path: Path,
) -> None:
    uow = FailingCompletionUnitOfWork()
    service, _, storage = _upload_service(tmp_path, unit_of_work=uow)

    target = await service.create_upload(
        workspace_id=WORKSPACE_ID,
        created_by_user_id=TEST_USER_ID,
        filename="page.png",
        byte_size=len(PNG_BYTES),
    )
    await service.receive_content(
        workspace_id=WORKSPACE_ID,
        upload_id=target.upload_id,
        stream=BytesIO(PNG_BYTES),
    )
    with pytest.raises(RuntimeError, match="completion commit failed"):
        await service.complete_upload(
            workspace_id=WORKSPACE_ID,
            upload_id=target.upload_id,
        )

    row = await _upload_row(uow, target.upload_id)
    assert row is not None
    assert row.status is UploadStatus.PENDING

    stored_artifacts = await _artifacts(uow, ArtifactTypeKey("file.png", 1))

    assert stored_artifacts == []

    cleaned = await service.cleanup_abandoned(older_than=timedelta(0))
    remaining_upload = await _upload_row(uow, target.upload_id)
    remaining_object = await storage.stat(BUCKET, f"objects/{target.upload_id}")

    assert cleaned == 1
    assert remaining_upload is None
    assert remaining_object is None


def _upload_ok(
    api: TestSDK,
    filename: str,
    content: bytes,
    *,
    content_type: str | None = None,
) -> wire.ImageUploadItemResponse:
    target_response = api.uploads.create_upload(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateUploadRequest(
            filename=filename, byte_size=len(content), content_type=content_type
        ),
    )
    assert target_response.status_code == 201, target_response.text
    target = target_response.data
    sent = api.uploads.receive_upload_content(
        workspace_id=WORKSPACE_ID,
        upload_id=target.upload_id,
        content=content,
        headers=target.headers or None,
    )
    assert sent.status_code == 204, sent.text
    completed = api.uploads.complete_upload(
        workspace_id=WORKSPACE_ID, upload_id=target.upload_id
    )
    assert completed.status_code == 200, completed.text
    return completed.data


def test_upload_endpoint_reserves_then_completes(
    builtin_sdk: TestSDK,
) -> None:
    request = wire.CreateUploadRequest(
        filename="page.png", byte_size=len(PNG_BYTES), content_type="image/png"
    )

    reserved = builtin_sdk.uploads.create_upload(
        workspace_id=WORKSPACE_ID, body=request
    )

    assert reserved.status_code == 201, reserved.text
    target = reserved.data
    assert target.method == "PUT"
    assert target.kind == "api"
    assert target.url == (
        f"/v1/workspaces/{WORKSPACE_ID}/uploads/{target.upload_id}/content"
    )

    sent = builtin_sdk.uploads.receive_upload_content(
        workspace_id=WORKSPACE_ID,
        upload_id=target.upload_id,
        content=PNG_BYTES,
        headers=target.headers or None,
    )
    assert sent.status_code == 204

    completed = builtin_sdk.uploads.complete_upload(
        workspace_id=WORKSPACE_ID, upload_id=target.upload_id
    )
    assert completed.status_code == 200, completed.text
    body = completed.data
    assert body.upload_key == target.upload_id
    assert body.artifact_id is not None
    assert body.filename == "page.png"
    assert body.byte_size == len(PNG_BYTES)
    assert body.artifact_type == "file.png@1"
    assert body.notice is None


def test_upload_endpoint_rejects_an_oversize_reservation(
    builtin_client: TestClient,
    tmp_path: Path,
) -> None:
    uow = InMemoryUnitOfWork()
    config = UploadServiceConfig(max_upload_bytes=1024 * 1024)
    service, _, _ = _upload_service(
        tmp_path,
        max_upload_bytes=config.max_upload_bytes,
        unit_of_work=uow,
    )
    application = cast(FastAPI, builtin_client.app)
    application.dependency_overrides[upload_service] = lambda: service

    api = TestSDK(builtin_client)
    response = api.raw.post(
        f"/v1/workspaces/{WORKSPACE_ID}/uploads",
        json={
            "filename": "large.bin",
            "byte_size": 1024 * 1024 + 1,
            "content_type": "application/octet-stream",
        },
    )

    assert response.status_code == 413
    body = response.json()
    assert body["code"] == "upload.too_large"
    assert body["detail"] == (
        "Upload 'large.bin' exceeds the upload limit of 1048576 bytes"
    )

    uploads = asyncio.run(_uploads(uow, WORKSPACE_ID))
    stored_files = asyncio.run(_stored_files(tmp_path / "objects"))

    assert uploads == []
    assert stored_files == []


def test_upload_endpoint_rejects_an_unparseable_content_length(
    builtin_sdk: TestSDK,
) -> None:
    target_response = builtin_sdk.uploads.create_upload(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateUploadRequest(
            filename="page.png", byte_size=len(PNG_BYTES), content_type=None
        ),
    )
    assert target_response.status_code == 201, target_response.text
    target = target_response.data

    # A chunked body keeps the test client from recomputing the one header the
    # route reads before it touches a single byte.
    response = builtin_sdk.raw.put(
        target.url,
        content=_chunks(PNG_BYTES),
        headers={"Content-Length": "not-a-number"},
    )

    assert response.status_code == 400
    body = response.json()
    assert body["code"] == "upload.invalid_content_length"
    assert body["detail"] == "Content-Length must be an integer"


def test_upload_endpoint_reports_a_file_format_mismatch(
    builtin_sdk: TestSDK,
) -> None:
    content = b"not a png"
    target_response = builtin_sdk.uploads.create_upload(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateUploadRequest(
            filename="scan.png", byte_size=len(content), content_type=None
        ),
    )
    assert target_response.status_code == 201, target_response.text
    target = target_response.data
    sent = builtin_sdk.uploads.receive_upload_content(
        workspace_id=WORKSPACE_ID,
        upload_id=target.upload_id,
        content=content,
        headers=target.headers or None,
    )
    assert sent.status_code == 204, sent.text
    response = builtin_sdk.raw.post(
        f"/v1/workspaces/{WORKSPACE_ID}/uploads/{target.upload_id}/complete"
    )

    assert response.status_code == 422
    body = response.json()
    assert body["code"] == "upload.file_format_mismatch"
    assert body["detail"] == (
        "'scan.png' does not look like a PNG file. "
        "Rename it or convert it, then try again."
    )


def test_upload_endpoint_carries_the_resolved_artifact_type(
    builtin_sdk: TestSDK,
) -> None:
    body = _upload_ok(builtin_sdk, "Scan.PNG", PNG_BYTES, content_type="image/png")

    assert body.artifact_type == "file.png@1"
    assert body.notice is None


def test_upload_endpoint_shows_the_blob_informational_line(
    builtin_sdk: TestSDK,
) -> None:
    body = _upload_ok(builtin_sdk, "notes.xyz", b"opaque bytes")

    assert body.artifact_type == "file.blob@1"
    assert body.notice == "Format not recognized, stored as a blob."


def test_upload_endpoint_requires_content_only_on_the_local_backend(
    builtin_sdk: TestSDK,
) -> None:
    target_response = builtin_sdk.uploads.create_upload(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateUploadRequest(
            filename="page.png", byte_size=len(PNG_BYTES), content_type=None
        ),
    )
    assert target_response.status_code == 201, target_response.text
    target = target_response.data

    sent = builtin_sdk.uploads.receive_upload_content(
        workspace_id=WORKSPACE_ID,
        upload_id=target.upload_id,
        content=PNG_BYTES,
        headers=target.headers or None,
    )
    assert sent.status_code == 204


def test_a_stalled_upload_body_is_dropped_rather_than_held_open(
    tmp_path: Path,
) -> None:
    """The receive window alone bounds a trickle, because the target lifetime does not.

    The target lifetime bounds when a PUT may start, so a client that stops sending
    after starting would otherwise keep the request, its spooled bytes and a worker
    open until the connection itself died.
    """

    database_url = f"sqlite+aiosqlite:///{tmp_path / 'api.sqlite3'}"
    asyncio.run(create_schema(database_url))
    components = build_workbench_components(
        plugin_registry=build_explicit_plugin_registry(),
        workspace=tmp_path / "workbench",
        unit_of_work=SqlAlchemyUnitOfWork(create_database(database_url).sessions),
    )
    stalled = components.upload_config.model_copy(
        update={"upload_receive_timeout": timedelta(milliseconds=20)}
    )
    with sdk_with_overrides(
        settings=Settings(
            app=AppConfig(
                workspace=tmp_path / "workbench",
                database_url=SecretStr(database_url),
            )
        ),
        overrides={
            **workbench_dependency_overrides(components),
            upload_config: lambda: stalled,
        },
    ) as api:
        target_response = api.uploads.create_upload(
            workspace_id=WORKSPACE_ID,
            body=wire.CreateUploadRequest(
                filename="page.png", byte_size=len(PNG_BYTES), content_type=None
            ),
        )
        assert target_response.status_code == 201, target_response.text
        target = target_response.data
        response = api.raw.request(
            target.method,
            target.url,
            content=_trickle(PNG_BYTES),
            headers=dict(target.headers) or None,
        )

    assert response.status_code == 408
    detail = error_body(response).detail
    assert isinstance(detail, str)
    assert "did not arrive" in str(detail)


async def _chunks(payload: bytes) -> AsyncIterator[bytes]:
    yield payload


async def _trickle(payload: bytes) -> AsyncIterator[bytes]:
    """Send the first chunk, then stop: the rest of the body never arrives."""

    yield payload[:4]
    await asyncio.Event().wait()


class _PresigningStore:
    """A deployment whose storage signs its own upload targets."""

    def __init__(self, inner: LocalFileObjectStore) -> None:
        self._inner = inner

    async def create_presigned_upload(
        self,
        bucket: str,
        path: str,
        *,
        expires_in: timedelta,
    ):
        from datetime import UTC, datetime

        from grafy_core.ports.storage import PresignedUploadTarget

        del expires_in
        return PresignedUploadTarget(
            url=f"https://storage.example.test/{bucket}/{path}",
            method="PUT",
            expires_at=datetime.now(UTC) + timedelta(minutes=15),
            required_headers={"If-None-Match": "*"},
        )

    async def save(self, command: SaveFileCommand) -> StoredFile:
        return await self._inner.save(command)

    async def move(self, bucket: str, source_path: str, destination_path: str) -> None:
        await self._inner.move(bucket, source_path, destination_path)

    async def load(self, bucket: str, path: str) -> FileStreamProtocol:
        return await self._inner.load(bucket, path)

    async def open_chunks(self, bucket: str, path: str):
        return await self._inner.open_chunks(bucket, path)

    async def stat(self, bucket: str, path: str) -> StoredObjectInfo | None:
        return await self._inner.stat(bucket, path)

    async def load_range(
        self,
        bucket: str,
        path: str,
        start: int,
        end_exclusive: int,
    ) -> bytes:
        return await self._inner.load_range(bucket, path, start, end_exclusive)

    async def delete(self, bucket: str, path: str) -> None:
        await self._inner.delete(bucket, path)


async def test_a_presigning_deployment_hands_out_signed_targets_only(
    tmp_path: Path,
) -> None:
    presigning = _PresigningStore(LocalFileObjectStore(tmp_path / "objects"))
    service, _, _ = _upload_service(tmp_path, presigning=presigning)

    assert service.accepts_direct_upload is False

    target = await service.create_upload(
        workspace_id=WORKSPACE_ID,
        created_by_user_id=TEST_USER_ID,
        filename="page.png",
        byte_size=len(PNG_BYTES),
    )
    assert target.kind == "storage"
    assert target.url == (
        f"https://storage.example.test/{BUCKET}/objects/{target.upload_id}"
    )
    assert target.headers == {"If-None-Match": "*"}

    with pytest.raises(UploadTransportUnsupportedError, match="signed URLs"):
        await service.receive_content(
            workspace_id=WORKSPACE_ID,
            upload_id=target.upload_id,
            stream=BytesIO(PNG_BYTES),
        )
