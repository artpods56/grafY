"""Inspect and promote one received upload."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from uuid import UUID

from grafy_core.artifacts import ArtifactObject, ArtifactTypeKey, ArtifactTypeSpec
from grafy_core.domain.uploads import UploadStatus
from grafy_core.ports.storage import FileStoragePort
from grafy_core.ports.uploads import UploadUnitOfWorkPort

from grafy_api.features.uploads.contracts import (
    ArtifactWriter,
    UploadLifecycleContext,
    UploadResult,
)
from grafy_api.features.uploads.errors import (
    FileFormatMismatchError,
    UploadExpiredError,
    UploadInspectionError,
    UploadStateError,
    UploadTooLargeError,
)
from grafy_api.features.uploads.inspection import inspect_upload_async


@dataclass(frozen=True, slots=True)
class CompleteUpload:
    mutations: ArtifactWriter
    storage: FileStoragePort
    lifecycle: UploadLifecycleContext
    uow_factory: Callable[[], UploadUnitOfWorkPort]
    artifact_types: Mapping[tuple[str, int], ArtifactTypeSpec]
    extension_claims: Mapping[str, ArtifactTypeKey]
    storage_backend: str
    max_upload_bytes: int
    upload_lifetime: timedelta

    async def run(
        self,
        *,
        workspace_id: UUID,
        upload_id: UUID,
    ) -> UploadResult:
        record = await self.lifecycle.load_upload(workspace_id, upload_id)
        if record.status is UploadStatus.READY:
            return self.lifecycle.result_from_ready(record)
        if record.status is not UploadStatus.PENDING:
            raise UploadStateError(
                f"Upload {upload_id} is {record.status.value} and cannot be used"
            )
        if self.lifecycle.is_past_lifetime(record):
            await self.lifecycle.mark_terminal(record, UploadStatus.EXPIRED)
            raise UploadExpiredError(
                f"Upload {record.original_filename!r} expired before it was used"
            )

        stored = await self.storage.stat(record.bucket, record.object_key)
        if stored is None:
            await self.lifecycle.mark_terminal(record, UploadStatus.FAILED)
            raise UploadStateError(
                f"Upload {record.original_filename!r} has no stored bytes"
            )
        if stored.byte_size > self.max_upload_bytes:
            await self.lifecycle.mark_terminal(record, UploadStatus.FAILED)
            raise UploadTooLargeError(
                f"Upload {record.original_filename!r} exceeds the upload limit of "
                f"{self.max_upload_bytes} bytes"
            )

        try:
            inspection = await inspect_upload_async(
                storage=self.storage,
                bucket=record.bucket,
                object_key=record.object_key,
                original_filename=record.original_filename,
                expected_size=record.expected_size,
                max_upload_bytes=self.max_upload_bytes,
                artifact_types=self.artifact_types,
                extension_claims=self.extension_claims,
                declared_byte_size=stored.byte_size,
            )
        except FileFormatMismatchError:
            await self.lifecycle.mark_terminal(record, UploadStatus.FAILED)
            raise
        except UploadInspectionError as exc:
            await self.lifecycle.mark_terminal(record, UploadStatus.FAILED)
            message = str(exc)
            if "exceeds the upload limit" in message:
                raise UploadTooLargeError(message) from exc
            if "declared" in message and "were stored" in message:
                raise UploadStateError(message) from exc
            raise UploadStateError(message) from exc

        key = inspection.artifact_type
        artifact = ArtifactObject(
            workspace_id=workspace_id,
            artifact_type=key.id,
            schema_version=key.schema_version,
            content_type=record.content_type or "application/octet-stream",
            storage_backend=self.storage_backend,
            bucket=record.bucket,
            object_key=record.object_key,
            byte_size=inspection.byte_size,
            sha256=inspection.sha256,
            metadata={"original_filename": record.original_filename},
        )
        completed_at = datetime.now(UTC)
        not_older_than = datetime.now(UTC) - self.upload_lifetime
        async with self.uow_factory() as uow:
            # Insert the artifact first so the upload row's foreign key is valid
            # in the same transaction. A losing finalize rolls both writes back.
            await self.mutations.add(uow, artifact)
            finalized = await uow.uploads.finalize_if_pending(
                workspace_id,
                upload_id,
                actual_size=inspection.byte_size,
                sha256=inspection.sha256,
                artifact_type=key.id,
                artifact_schema_version=key.schema_version,
                artifact_id=artifact.id,
                completed_at=completed_at,
                not_older_than=not_older_than,
            )
            if finalized is not None:
                await uow.commit()
                return UploadResult(upload=finalized, artifact_type=key)

            await uow.rollback()

        # Rollback expires ORM instances. Read the winner in a fresh transaction.
        async with self.uow_factory() as uow:
            current = await uow.uploads.get(workspace_id, upload_id)

        if current is not None and current.status is UploadStatus.READY:
            return self.lifecycle.result_from_ready(current)
        if current is not None and current.status is UploadStatus.EXPIRED:
            raise UploadExpiredError(
                f"Upload {record.original_filename!r} expired before it was used"
            )
        raise UploadStateError(
            f"Upload {record.original_filename!r} is no longer pending"
        )


__all__ = ["CompleteUpload"]
