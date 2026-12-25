"""Presigned upload lifecycle: authorize, receive, validate, then promote.

The API never buffers a whole upload. A client first reserves one upload and
receives a short-lived target; the bytes then travel straight to object storage
(or, on the local backend, to this API's own content route). Completion is the
only step that inspects content, and it streams.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Self
from uuid import UUID

from grafy_core.artifacts import ArtifactTypeKey, ArtifactTypeSpec
from grafy_core.domain.uploads import Upload, UploadStatus
from grafy_core.ports.storage import (
    FileStoragePort,
    PresigningStorage,
    ReadableStream,
)
from grafy_core.ports.uploads import UploadUnitOfWorkPort

from grafy_api.features.uploads.cleanup_abandoned import CleanupAbandoned
from grafy_api.features.uploads.complete_upload import CompleteUpload
from grafy_api.features.uploads.contracts import (
    ArtifactWriter,
    StaleTempCleanupPort,
    UploadResult,
    UploadServiceConfig,
    UploadTarget,
)
from grafy_api.features.uploads.create_upload import CreateUpload
from grafy_api.features.uploads.errors import (
    UploadExpiredError,
    UploadNotFoundError,
    UploadStateError,
)
from grafy_api.features.uploads.receive_content import ReceiveContent
from grafy_api.shared.tracing import tracer


@dataclass(frozen=True, slots=True)
class _UploadLifecycle:
    uow_factory: Callable[[], UploadUnitOfWorkPort]
    upload_lifetime: timedelta
    upload_target_ttl: timedelta

    async def load_upload(self, workspace_id: UUID, upload_id: UUID) -> Upload:
        async with self.uow_factory() as uow:
            record = await uow.uploads.get(workspace_id, upload_id)
        if record is None:
            raise UploadNotFoundError(
                f"Upload {upload_id} was not found in workspace {workspace_id}"
            )
        return record

    async def require_pending(
        self,
        workspace_id: UUID,
        upload_id: UUID,
        *,
        started_at: datetime | None = None,
    ) -> Upload:
        record = await self.load_upload(workspace_id, upload_id)
        if record.status is UploadStatus.READY:
            raise UploadStateError(f"Upload {upload_id} is already complete")
        if record.status is not UploadStatus.PENDING:
            raise UploadStateError(
                f"Upload {upload_id} is {record.status.value} and cannot be used"
            )
        if self.is_past_lifetime(record):
            await self.mark_terminal(record, UploadStatus.EXPIRED)
            raise UploadExpiredError(
                f"Upload {record.original_filename!r} expired before it was used"
            )
        started = datetime.now(UTC) if started_at is None else started_at
        if started > record.created_at + self.upload_target_ttl:
            raise UploadExpiredError(
                f"Upload {record.original_filename!r} expired before it was used"
            )
        return record

    def is_past_lifetime(self, record: Upload) -> bool:
        return datetime.now(UTC) - record.created_at > self.upload_lifetime

    async def mark_terminal(
        self,
        record: Upload,
        status: UploadStatus,
    ) -> Upload | None:
        async with self.uow_factory() as uow:
            updated = await uow.uploads.mark_terminal_if_pending(
                record.workspace_id,
                record.upload_id,
                status=status,
            )
            if updated is not None:
                await uow.commit()
            else:
                await uow.rollback()
            return updated

    def result_from_ready(self, record: Upload) -> UploadResult:
        if (
            record.artifact_type is None
            or record.artifact_schema_version is None
            or record.artifact_id is None
        ):
            raise UploadStateError(
                f"Upload {record.upload_id} is ready without an artifact association"
            )
        return UploadResult(
            upload=record,
            artifact_type=ArtifactTypeKey(
                record.artifact_type,
                record.artifact_schema_version,
            ),
        )


class UploadService:
    """Reserve, validate, and promote uploaded files without a queue."""

    def __init__(
        self,
        *,
        config: UploadServiceConfig,
        mutations: ArtifactWriter,
        storage: FileStoragePort,
        unit_of_work_factory: Callable[[], UploadUnitOfWorkPort],
        artifact_types: Mapping[tuple[str, int], ArtifactTypeSpec],
        extension_claims: Mapping[str, ArtifactTypeKey],
        bucket: str,
        storage_backend: str,
        presigning: PresigningStorage | None = None,
        stale_temp_cleanup: StaleTempCleanupPort | None = None,
    ) -> None:
        lifecycle = _UploadLifecycle(
            uow_factory=unit_of_work_factory,
            upload_lifetime=config.upload_lifetime,
            upload_target_ttl=config.upload_target_ttl,
        )
        self._create_upload = CreateUpload(
            uow_factory=unit_of_work_factory,
            bucket=bucket,
            upload_target_ttl=config.upload_target_ttl,
            upload_route_prefix=config.upload_route_prefix.rstrip("/"),
            presigning=presigning,
        )
        self._receive_content = ReceiveContent(
            storage=storage,
            lifecycle=lifecycle,
            max_upload_bytes=config.max_upload_bytes,
            accepts_direct_upload=presigning is None,
        )
        self._complete_upload = CompleteUpload(
            mutations=mutations,
            storage=storage,
            lifecycle=lifecycle,
            uow_factory=unit_of_work_factory,
            artifact_types=artifact_types,
            extension_claims=extension_claims,
            storage_backend=storage_backend,
            max_upload_bytes=config.max_upload_bytes,
            upload_lifetime=config.upload_lifetime,
        )
        self._cleanup_abandoned = CleanupAbandoned(
            storage=storage,
            lifecycle=lifecycle,
            uow_factory=unit_of_work_factory,
            upload_lifetime=config.upload_lifetime,
            upload_target_ttl=config.upload_target_ttl,
            upload_receive_timeout=config.upload_receive_timeout,
            stale_temp_cleanup=stale_temp_cleanup,
        )

    @classmethod
    def from_config(
        cls,
        config: UploadServiceConfig,
        *,
        mutations: ArtifactWriter,
        storage: FileStoragePort,
        unit_of_work_factory: Callable[[], UploadUnitOfWorkPort],
        artifact_types: Mapping[tuple[str, int], ArtifactTypeSpec],
        extension_claims: Mapping[str, ArtifactTypeKey],
        bucket: str,
        storage_backend: str,
        presigning: PresigningStorage | None = None,
        stale_temp_cleanup: StaleTempCleanupPort | None = None,
    ) -> Self:
        return cls(
            mutations=mutations,
            config=config,
            storage=storage,
            unit_of_work_factory=unit_of_work_factory,
            artifact_types=artifact_types,
            extension_claims=extension_claims,
            bucket=bucket,
            storage_backend=storage_backend,
            presigning=presigning,
            stale_temp_cleanup=stale_temp_cleanup,
        )

    @property
    def accepts_direct_upload(self) -> bool:
        """Whether this deployment receives bytes on its own content route."""

        return self._receive_content.accepts_direct_upload

    @property
    def max_upload_bytes(self) -> int:
        return self._receive_content.max_upload_bytes

    async def create_upload(
        self,
        *,
        workspace_id: UUID,
        created_by_user_id: UUID | None,
        filename: str,
        byte_size: int,
        content_type: str | None = None,
    ) -> UploadTarget:
        with tracer().start_as_current_span(
            "upload.create",
            attributes={
                "grafy.workspace_id": str(workspace_id),
                "grafy.byte_size": byte_size,
            },
        ) as span:
            target = await self._create_upload.run(
                workspace_id=workspace_id,
                created_by_user_id=created_by_user_id,
                filename=filename,
                byte_size=byte_size,
                content_type=content_type,
            )
            span.set_attribute("grafy.upload_id", str(target.upload_id))
            return target

    async def require_receivable(
        self,
        *,
        workspace_id: UUID,
        upload_id: UUID,
    ) -> None:
        """Refuse a PUT before its body is read, not after it has all arrived.

        The content route spools the body before storing it, so without this check a
        large upload to an expired or unknown target is refused only once every byte
        has crossed the network.
        """

        await self._receive_content.require_receivable(
            workspace_id=workspace_id,
            upload_id=upload_id,
        )

    async def receive_content(
        self,
        *,
        workspace_id: UUID,
        upload_id: UUID,
        stream: ReadableStream,
        started_at: datetime | None = None,
    ) -> None:
        """Store bytes a client sent to this API's own content route.

        ``started_at`` is when the PUT began. The target lifetime bounds when a
        transfer may start, so a large body that started in time is not refused
        because it is still arriving when the target expires.
        """

        with tracer().start_as_current_span(
            "upload.receive",
            attributes={
                "grafy.workspace_id": str(workspace_id),
                "grafy.upload_id": str(upload_id),
            },
        ):
            await self._receive_content.run(
                workspace_id=workspace_id,
                upload_id=upload_id,
                stream=stream,
                started_at=started_at,
            )

    async def store_reserved_bytes(
        self,
        *,
        workspace_id: UUID,
        upload_id: UUID,
        stream: ReadableStream,
    ) -> None:
        """Write bytes for an upload this process reserved.

        A client PUT still goes through ``receive_content``, which refuses a
        deployment that only accepts signed URLs. Seeding a bundled file is not
        that PUT. The bytes never leave the process, so either transport can
        take them, and completion still inspects the stored object.
        """

        await self._receive_content.store_reserved_bytes(
            workspace_id=workspace_id,
            upload_id=upload_id,
            stream=stream,
        )

    async def complete_upload(
        self,
        *,
        workspace_id: UUID,
        upload_id: UUID,
    ) -> UploadResult:
        with tracer().start_as_current_span(
            "upload.complete",
            attributes={
                "grafy.workspace_id": str(workspace_id),
                "grafy.upload_id": str(upload_id),
            },
        ) as span:
            result = await self._complete_upload.run(
                workspace_id=workspace_id,
                upload_id=upload_id,
            )
            if result.artifact_type is not None:
                span.set_attribute("grafy.artifact_type", result.artifact_type.id)
            return result

    async def cleanup_abandoned(
        self,
        *,
        older_than: timedelta | None = None,
        limit: int = 500,
    ) -> int:
        """Expire abandoned uploads and retry deletion of terminal tracking rows.

        Storage IO runs outside database transactions. A failed object delete
        keeps the terminal row so a later sweep can retry. READY uploads are
        never deleted.
        """

        return await self._cleanup_abandoned.run(
            older_than=older_than,
            limit=limit,
        )


__all__ = ["UploadService"]
