"""Reserve one upload and return its byte destination."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import timedelta
from mimetypes import guess_type
from pathlib import Path
from uuid import UUID, uuid4

from grafy_core.artifacts.documents import GpkgFile
from grafy_core.domain.uploads import Upload
from grafy_core.ports.storage import PresigningStorage
from grafy_core.ports.uploads import UploadUnitOfWorkPort

from grafy_api.features.uploads.contracts import UploadTarget


def _content_type_for_filename(filename: str) -> str:
    guessed = guess_type(filename)[0]
    if guessed is not None:
        return guessed
    if Path(filename).suffix.casefold() == GpkgFile.suffix:
        return GpkgFile.media_type
    return "application/octet-stream"


@dataclass(frozen=True, slots=True)
class CreateUpload:
    uow_factory: Callable[[], UploadUnitOfWorkPort]
    bucket: str
    upload_target_ttl: timedelta
    upload_route_prefix: str
    presigning: PresigningStorage | None

    async def run(
        self,
        *,
        workspace_id: UUID,
        created_by_user_id: UUID | None,
        filename: str,
        byte_size: int,
        content_type: str | None = None,
    ) -> UploadTarget:
        upload_id = uuid4()
        record = Upload(
            workspace_id=workspace_id,
            upload_id=upload_id,
            original_filename=filename,
            bucket=self.bucket,
            object_key=self._object_key(upload_id),
            expected_size=byte_size,
            content_type=content_type or _content_type_for_filename(filename),
            created_by_user_id=created_by_user_id,
        )
        async with self.uow_factory() as uow:
            await uow.uploads.add(record)
            await uow.commit()

        expires_at = record.created_at + self.upload_target_ttl
        if self.presigning is None:
            return UploadTarget(
                upload_id=upload_id,
                url=(
                    f"{self.upload_route_prefix}/workspaces/{record.workspace_id}"
                    f"/uploads/{record.upload_id}/content"
                ),
                method="PUT",
                expires_at=expires_at,
                kind="api",
                headers={},
            )

        signed = await self.presigning.create_presigned_upload(
            record.bucket,
            record.object_key,
            expires_in=self.upload_target_ttl,
        )
        return UploadTarget(
            upload_id=upload_id,
            url=signed.url,
            method=signed.method,
            expires_at=signed.expires_at,
            kind="storage",
            headers=dict(signed.required_headers),
        )

    def _object_key(self, upload_id: UUID) -> str:
        return f"objects/{upload_id}"


__all__ = ["CreateUpload"]
