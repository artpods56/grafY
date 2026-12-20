"""Receive bytes for a reserved upload through the API or in process."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import final
from uuid import UUID

from grafy_core.domain.uploads import Upload
from grafy_core.ports.storage import FileStoragePort, ReadableStream, SaveFileCommand

from grafy_api.features.uploads.contracts import ByteReader, UploadLifecycleContext
from grafy_api.features.uploads.errors import (
    UploadTooLargeError,
    UploadTransportUnsupportedError,
)


@final
class _LimitedReader:
    """Stream adapter that fails once one upload exceeds its byte limit."""

    def __init__(self, stream: ByteReader, max_bytes: int, label: str) -> None:
        self._stream = stream
        self._max_bytes = max_bytes
        self._label = label
        self._byte_count = 0

    def read(self, size: int = -1, /) -> bytes:
        chunk = self._stream.read(size)
        self._byte_count += len(chunk)
        if self._byte_count > self._max_bytes:
            raise UploadTooLargeError(
                f"Upload {self._label!r} exceeds the upload limit of "
                f"{self._max_bytes} bytes"
            )
        return chunk


@dataclass(frozen=True, slots=True)
class ReceiveContent:
    storage: FileStoragePort
    lifecycle: UploadLifecycleContext
    max_upload_bytes: int
    accepts_direct_upload: bool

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

        if not self.accepts_direct_upload:
            raise UploadTransportUnsupportedError(
                "This deployment accepts upload bytes only through signed URLs"
            )
        _ = await self.lifecycle.require_pending(workspace_id, upload_id)

    async def run(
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

        if not self.accepts_direct_upload:
            raise UploadTransportUnsupportedError(
                "This deployment accepts upload bytes only through signed URLs"
            )
        record = await self.lifecycle.require_pending(
            workspace_id, upload_id, started_at=started_at
        )
        command = self._command(record, stream)
        try:
            _ = await self.storage.save(command)
        except UploadTooLargeError:
            # Local create-only writes clean their own temps. Do not delete the
            # destination: another writer may have published successfully.
            raise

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

        record = await self.lifecycle.require_pending(workspace_id, upload_id)
        command = self._command(record, stream)
        _ = await self.storage.save(command)

    def _command(self, record: Upload, stream: ReadableStream) -> SaveFileCommand:
        return SaveFileCommand(
            bucket=record.bucket,
            path=record.object_key,
            stream=_LimitedReader(
                stream,
                self.max_upload_bytes,
                record.original_filename,
            ),
            content_type=record.content_type or "application/octet-stream",
            metadata={"original_filename": record.original_filename},
        )


__all__ = ["ReceiveContent"]
