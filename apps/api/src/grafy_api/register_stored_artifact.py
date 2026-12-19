"""Register an already-stored object as a Workspace Library artifact.

Large rasters (such as multi-gigabyte BigTIFF COGs) exceed browser and single-PUT
S3 upload limits. Operators copy those objects into the deployment's storage
bucket directly (for example via ``mc cp``) and run this module to validate the
stored bytes, compute their authoritative SHA-256, and create the Library
``ArtifactObject`` row in PostgreSQL or SQLite without starting the API server.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from mimetypes import guess_type
from pathlib import Path
from typing import Protocol
from uuid import UUID

from grafy_core.artifacts import (
    ArtifactObject,
    ArtifactTypeKey,
    ArtifactTypeSpec,
    LibraryProvenance,
)
from grafy_core.domain.identity import Workspace
from grafy_core.file_contracts import (
    BUILTIN_FILE_FORMATS,
    TIFF_FILE,
    build_extension_table,
)
from grafy_core.ports.artifacts import ArtifactRepositoryPort
from grafy_core.ports.identity import IdentityRepositoryPort
from grafy_core.ports.storage import FileStoragePort
from grafy_core.ports.transactions import TransactionPort
from grafy_crypto.grants import is_safe_key
from grafy_persistence.database import create_database
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork

from grafy_api.bootstrap.families import build_application_registry
from grafy_api.shared.settings import Settings, get_settings
from grafy_api.bootstrap.storage import configured_file_storage
from grafy_api.upload_inspection import inspect_upload_async


class RegisterStoredArtifactError(RuntimeError):
    """The stored object or registration arguments failed validation."""


class _RegistrationUnitOfWorkPort(TransactionPort, Protocol):
    @property
    def artifacts(self) -> ArtifactRepositoryPort: ...

    @property
    def identity(self) -> IdentityRepositoryPort: ...


@dataclass(frozen=True, slots=True)
class RegisteredStoredArtifact:
    artifact_id: UUID | None
    workspace_id: UUID
    workspace_slug: str
    artifact_type: str
    schema_version: int
    content_type: str
    bucket: str
    object_key: str
    byte_size: int
    sha256: str
    original_filename: str
    library_name: str
    dry_run: bool

    def to_json_dict(self) -> dict[str, object]:
        return {
            "artifact_id": None if self.artifact_id is None else str(self.artifact_id),
            "workspace_id": str(self.workspace_id),
            "workspace_slug": self.workspace_slug,
            "artifact_type": f"{self.artifact_type}@{self.schema_version}",
            "content_type": self.content_type,
            "bucket": self.bucket,
            "object_key": self.object_key,
            "byte_size": self.byte_size,
            "sha256": self.sha256,
            "original_filename": self.original_filename,
            "library_name": self.library_name,
            "dry_run": self.dry_run,
        }


def _validated_filename(filename: str) -> str:
    cleaned = filename.strip()
    if not cleaned or cleaned in {".", ".."}:
        raise RegisterStoredArtifactError("Filename must be a non-empty file name")
    if "/" in cleaned or "\\" in cleaned or Path(cleaned).name != cleaned:
        raise RegisterStoredArtifactError(
            f"Filename must not contain directory separators: {filename!r}"
        )
    return cleaned


def _resolved_content_type(
    explicit: str | None,
    *,
    filename: str,
    artifact_type: ArtifactTypeKey,
) -> str:
    if explicit is not None and explicit.strip():
        return explicit.strip()
    if artifact_type == TIFF_FILE.key:
        return "image/tiff"
    guessed = guess_type(filename)[0]
    return guessed or "application/octet-stream"


async def _resolve_workspace(
    uow: _RegistrationUnitOfWorkPort,
    workspace_selector: str,
) -> Workspace:
    selector = workspace_selector.strip()
    if not selector:
        raise RegisterStoredArtifactError("Workspace slug or UUID is required")
    workspace: Workspace | None = None
    try:
        workspace_id = UUID(selector)
    except ValueError:
        workspace_id = None
    if workspace_id is not None:
        workspace = await uow.identity.get_workspace(workspace_id)
    if workspace is None:
        workspace = await uow.identity.get_workspace_by_slug(selector)
    if workspace is None:
        raise RegisterStoredArtifactError(
            f"Workspace not found: {workspace_selector!r}"
        )
    return workspace


async def register_stored_artifact(
    *,
    uow_factory: Callable[[], _RegistrationUnitOfWorkPort],
    storage: FileStoragePort,
    storage_backend: str,
    bucket: str,
    artifact_types: Mapping[tuple[str, int], ArtifactTypeSpec],
    extension_claims: Mapping[str, ArtifactTypeKey],
    workspace: str,
    object_key: str,
    filename: str,
    content_type: str | None = None,
    expected_sha256: str | None = None,
    library_name: str | None = None,
    dry_run: bool = False,
) -> RegisteredStoredArtifact:
    """Validate an object already present in storage and register it in Library."""
    if not is_safe_key(object_key):
        raise RegisterStoredArtifactError(
            f"Object key {object_key!r} is not allowed by tiler grant rules"
        )
    original_filename = _validated_filename(filename)
    normalized_expected_sha256: str | None = None
    if expected_sha256 is not None:
        normalized_expected_sha256 = expected_sha256.strip().lower()
        if len(normalized_expected_sha256) != 64 or any(
            ch not in "0123456789abcdef" for ch in normalized_expected_sha256
        ):
            raise RegisterStoredArtifactError(
                "expected_sha256 must be a 64-character hexadecimal SHA-256 digest"
            )
    resolved_library_name = (
        library_name.strip() if library_name is not None else original_filename
    )
    if not resolved_library_name:
        raise RegisterStoredArtifactError("library_name must not be blank")

    async with uow_factory() as uow:
        target_workspace = await _resolve_workspace(uow, workspace)
        existing = await uow.artifacts.count_artifacts_sharing_object(
            target_workspace.id,
            bucket=bucket,
            object_key=object_key,
            except_artifact_id=UUID(int=0),
        )
        if existing > 0:
            raise RegisterStoredArtifactError(
                f"Object {bucket}/{object_key} is already registered in workspace "
                f"{target_workspace.slug!r}"
            )

    stored = await storage.stat(bucket, object_key)
    if stored is None:
        raise RegisterStoredArtifactError(
            f"Stored object does not exist: {bucket}/{object_key}"
        )
    if stored.byte_size < 1:
        raise RegisterStoredArtifactError(
            f"Stored object {bucket}/{object_key} is empty"
        )

    inspection = await inspect_upload_async(
        storage=storage,
        bucket=bucket,
        object_key=object_key,
        original_filename=original_filename,
        expected_size=stored.byte_size,
        max_upload_bytes=stored.byte_size,
        artifact_types=artifact_types,
        extension_claims=extension_claims,
        declared_byte_size=stored.byte_size,
    )
    if (
        normalized_expected_sha256 is not None
        and inspection.sha256 != normalized_expected_sha256
    ):
        raise RegisterStoredArtifactError(
            f"SHA-256 mismatch for {bucket}/{object_key}: "
            f"expected {normalized_expected_sha256}, computed {inspection.sha256}"
        )

    resolved_content_type = _resolved_content_type(
        content_type,
        filename=original_filename,
        artifact_type=inspection.artifact_type,
    )
    if dry_run:
        return RegisteredStoredArtifact(
            artifact_id=None,
            workspace_id=target_workspace.id,
            workspace_slug=target_workspace.slug,
            artifact_type=inspection.artifact_type.id,
            schema_version=inspection.artifact_type.schema_version,
            content_type=resolved_content_type,
            bucket=bucket,
            object_key=object_key,
            byte_size=inspection.byte_size,
            sha256=inspection.sha256,
            original_filename=original_filename,
            library_name=resolved_library_name,
            dry_run=True,
        )

    provenance = LibraryProvenance.from_upload(
        saved_at=datetime.now(UTC),
        original_filename=original_filename,
    )
    artifact = ArtifactObject(
        workspace_id=target_workspace.id,
        artifact_type=inspection.artifact_type.id,
        schema_version=inspection.artifact_type.schema_version,
        content_type=resolved_content_type,
        storage_backend=storage_backend,
        bucket=bucket,
        object_key=object_key,
        byte_size=inspection.byte_size,
        sha256=inspection.sha256,
        metadata={"original_filename": original_filename},
        library_provenance=provenance,
        library_name=(
            resolved_library_name
            if resolved_library_name != original_filename
            else None
        ),
    )
    async with uow_factory() as uow:
        existing = await uow.artifacts.count_artifacts_sharing_object(
            target_workspace.id,
            bucket=bucket,
            object_key=object_key,
            except_artifact_id=artifact.id,
        )
        if existing > 0:
            raise RegisterStoredArtifactError(
                f"Object {bucket}/{object_key} is already registered in workspace "
                f"{target_workspace.slug!r}"
            )
        await uow.artifacts.add(artifact)
        await uow.commit()

    return RegisteredStoredArtifact(
        artifact_id=artifact.id,
        workspace_id=target_workspace.id,
        workspace_slug=target_workspace.slug,
        artifact_type=artifact.artifact_type,
        schema_version=artifact.schema_version,
        content_type=artifact.content_type,
        bucket=bucket,
        object_key=object_key,
        byte_size=inspection.byte_size,
        sha256=inspection.sha256,
        original_filename=original_filename,
        library_name=resolved_library_name,
        dry_run=False,
    )


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m grafy_api.register_stored_artifact",
        description=(
            "Validate an object already stored in the deployment's artifact bucket "
            "and register it in a Workspace Library."
        ),
    )
    parser.add_argument(
        "--workspace",
        required=True,
        help="Target Workspace slug (e.g. 'ihpan') or UUID.",
    )
    parser.add_argument(
        "--object-key",
        required=True,
        help="Relative object key inside GRAFY_STORAGE_BUCKET (e.g. 'objects/<name>').",
    )
    parser.add_argument(
        "--filename",
        required=True,
        help="Original filename used for format detection and Library provenance.",
    )
    parser.add_argument(
        "--content-type",
        default=None,
        help="Optional explicit MIME type (defaults from filename / resolved type).",
    )
    parser.add_argument(
        "--expected-sha256",
        default=None,
        help="Optional 64-char hex SHA-256 to cross-check against stored bytes.",
    )
    parser.add_argument(
        "--library-name",
        default=None,
        help="Optional display name in the Library (defaults to --filename).",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Inspect and hash the stored object without writing a database row.",
    )
    return parser


async def _run_cli(args: argparse.Namespace, settings: Settings | None = None) -> int:
    resolved = settings or get_settings()
    database = create_database(resolved.app.resolved_database_url)
    try:
        registry = build_application_registry()
        artifact_types = {
            (spec.key.id, spec.key.schema_version): spec
            for spec in (*BUILTIN_FILE_FORMATS, *registry.artifact_types)
        }
        extension_claims = build_extension_table(
            (spec.key, spec.extensions) for spec in artifact_types.values()
        )
        storage = configured_file_storage(resolved.storage, resolved.app.workspace)

        def uow_factory() -> SqlAlchemyUnitOfWork:
            return SqlAlchemyUnitOfWork(database.sessions, cleanups=database.cleanups)

        result = await register_stored_artifact(
            uow_factory=uow_factory,
            storage=storage,
            storage_backend=resolved.storage.storage_backend,
            bucket=resolved.storage.storage_bucket,
            artifact_types=artifact_types,
            extension_claims=extension_claims,
            workspace=args.workspace,
            object_key=args.object_key,
            filename=args.filename,
            content_type=args.content_type,
            expected_sha256=args.expected_sha256,
            library_name=args.library_name,
            dry_run=args.dry_run,
        )
    finally:
        await database.dispose()

    print(json.dumps(result.to_json_dict(), indent=2, sort_keys=True))
    return 0


def main(argv: Sequence[str] | None = None) -> int:
    args = _build_parser().parse_args(argv)
    try:
        return asyncio.run(_run_cli(args))
    except Exception as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
