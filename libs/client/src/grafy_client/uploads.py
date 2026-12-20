import asyncio
from collections.abc import AsyncIterator, Mapping
from mimetypes import guess_type
from pathlib import Path
from uuid import UUID

from grafy_client.models import (
    UploadItem,
    UploadTarget,
)
from grafy_client.transport import HttpTransport

_UPLOAD_CHUNK_BYTES = 1024 * 1024


async def _file_chunks(path: Path, chunk_bytes: int) -> AsyncIterator[bytes]:
    with path.open("rb") as handle:
        while chunk := await asyncio.to_thread(handle.read, chunk_bytes):
            yield chunk


class UploadClient:
    """Staged uploads: reserve a target, send the bytes there, then complete.

    The bytes never pass through a JSON body, so a file is limited only by the
    deployment's configured per-file limit, which reserve enforces up front.
    """

    def __init__(self, transport: HttpTransport) -> None:
        self._transport = transport

    async def reserve(
        self,
        workspace_id: UUID,
        *,
        filename: str,
        byte_size: int,
        content_type: str | None = None,
    ) -> UploadTarget:
        if filename.strip() == "":
            raise ValueError("Upload filename must not be blank")
        payload = await self._transport.request_json(
            operation="reserve upload",
            method="POST",
            path=f"/v1/workspaces/{workspace_id}/uploads",
            json_payload={
                "filename": filename,
                "byte_size": byte_size,
                "content_type": content_type,
            },
        )
        return UploadTarget.model_validate(payload)

    async def complete(self, workspace_id: UUID, upload_id: str) -> UploadItem:
        payload = await self._transport.request_json(
            operation="complete upload",
            method="POST",
            path=f"/v1/workspaces/{workspace_id}/uploads/{upload_id}/complete",
        )
        return UploadItem.model_validate(payload)

    async def upload(
        self,
        workspace_id: UUID,
        source: bytes | Path,
        *,
        filename: str | None = None,
        content_type: str | None = None,
        chunk_bytes: int = _UPLOAD_CHUNK_BYTES,
    ) -> UploadItem:
        """Upload bytes or a file and return the typed artifact ingest produced.

        A ``Path`` is streamed in ``chunk_bytes`` pieces, so a large GeoTIFF is never
        held in memory. ``filename`` defaults to the path's name and decides the
        file format the deployment assigns.
        """
        if isinstance(source, Path):
            resolved_name = filename or source.name
            byte_size = source.stat().st_size
            content: bytes | AsyncIterator[bytes] = _file_chunks(source, chunk_bytes)
        else:
            if filename is None:
                raise ValueError("Uploading bytes requires a filename")
            resolved_name = filename
            byte_size = len(source)
            content = source
        resolved_type = (
            content_type or guess_type(resolved_name)[0] or "application/octet-stream"
        )
        target = await self.reserve(
            workspace_id,
            filename=resolved_name,
            byte_size=byte_size,
            content_type=resolved_type,
        )
        headers: Mapping[str, str] = {
            **target.headers,
            "Content-Length": str(byte_size),
            "Content-Type": resolved_type,
        }
        _ = await self._transport.send(
            operation="send upload bytes",
            method=target.method,
            path=target.url,
            content=content,
            headers=headers,
            authenticate=target.kind == "api",
            sensitive_values=(target.url,) if target.kind == "storage" else (),
        )
        return await self.complete(workspace_id, target.upload_id)
