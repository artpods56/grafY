"""Contracts shared by the upload lifecycle handlers."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Literal, Protocol, Self
from uuid import UUID

from grafy_core.artifacts import ArtifactObject, ArtifactTypeKey
from grafy_core.domain.uploads import Upload, UploadStatus
from grafy_core.ports.artifacts import UnitOfWorkPort
from grafy_shared.config import (
    STAGED_UPLOAD_DEFAULT_MAX_BYTES,
    STAGED_UPLOAD_HARD_MAX_BYTES,
    UploadConfig,
)
from pydantic import BaseModel, Field, model_validator


class UploadServiceConfig(BaseModel):
    """Deployment knobs for upload reserve / receive / cleanup."""

    max_upload_bytes: int = Field(
        default=STAGED_UPLOAD_DEFAULT_MAX_BYTES,
        ge=1,
        le=STAGED_UPLOAD_HARD_MAX_BYTES,
    )
    upload_lifetime: timedelta = Field(default=timedelta(hours=24))
    upload_target_ttl: timedelta = Field(default=timedelta(minutes=15))
    upload_receive_timeout: timedelta = Field(default=timedelta(minutes=30))
    upload_route_prefix: str = "/v1"

    @model_validator(mode="after")
    def validate_relationships(self) -> Self:
        if self.upload_lifetime <= self.upload_target_ttl:
            raise ValueError("Upload lifetime must exceed its target lifetime")
        if self.upload_receive_timeout <= timedelta(0):
            raise ValueError("Upload receive timeout must be positive")
        return self

    @classmethod
    def from_settings(cls, cfg: UploadConfig) -> Self:
        return cls(
            max_upload_bytes=cfg.staged_upload_max_bytes,
            upload_lifetime=timedelta(seconds=cfg.upload_lifetime_seconds),
            upload_target_ttl=timedelta(seconds=cfg.upload_target_ttl_seconds),
            upload_receive_timeout=timedelta(
                seconds=cfg.upload_receive_timeout_seconds
            ),
        )


@dataclass(frozen=True, slots=True)
class UploadTarget:
    """Where a client should send the bytes of one reserved upload."""

    upload_id: UUID
    url: str
    method: str
    expires_at: datetime
    kind: Literal["api", "storage"]
    headers: Mapping[str, str]

    def __repr__(self) -> str:
        headers = (
            "{}"
            if not self.headers
            else "{"
            + ", ".join(f"{name}=<redacted>" for name in sorted(self.headers))
            + "}"
        )
        url = self.url if self.kind == "api" else "<redacted>"
        return (
            "UploadTarget("
            f"upload_id={self.upload_id!r}, url={url}, method={self.method!r}, "
            f"expires_at={self.expires_at!r}, kind={self.kind!r}, "
            f"headers={headers})"
        )


@dataclass(frozen=True, slots=True)
class UploadResult:
    """A completed upload and the file format ingest resolved for its bytes."""

    upload: Upload
    artifact_type: ArtifactTypeKey | None = None


class ByteReader(Protocol):
    """The only stream shape receiving upload bytes needs."""

    def read(self, size: int = -1, /) -> bytes: ...


class ArtifactWriter(Protocol):
    async def add(self, uow: UnitOfWorkPort, artifact: ArtifactObject) -> None: ...
    async def register(self, uow: UnitOfWorkPort, artifact: ArtifactObject) -> bool: ...


class StaleTempCleanupPort(Protocol):
    """Remove stale writer temporary files for a storage backend."""

    def cleanup_stale_temp_files(
        self,
        *,
        older_than: timedelta,
        now: datetime | None = None,
    ) -> int: ...


class UploadLifecycleContext(Protocol):
    """Row access and state guards shared by lifecycle handlers."""

    async def load_upload(self, workspace_id: UUID, upload_id: UUID) -> Upload: ...

    async def require_pending(
        self,
        workspace_id: UUID,
        upload_id: UUID,
        *,
        started_at: datetime | None = None,
    ) -> Upload: ...

    async def mark_terminal(
        self,
        record: Upload,
        status: UploadStatus,
    ) -> Upload | None: ...

    def is_past_lifetime(self, record: Upload) -> bool: ...

    def result_from_ready(self, record: Upload) -> UploadResult: ...


__all__ = [
    "ArtifactWriter",
    "ByteReader",
    "StaleTempCleanupPort",
    "UploadLifecycleContext",
    "UploadResult",
    "UploadServiceConfig",
    "UploadTarget",
]
