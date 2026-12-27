from collections.abc import Collection
from datetime import datetime
from itertools import batched
from typing import cast, override
from uuid import UUID

from grafy_core.artifacts import ArtifactObject, ArtifactTypeKey
from grafy_core.artifacts.names import artifact_source_name
from grafy_core.domain.uploads import Upload, UploadStatus
from grafy_core.ports.artifacts import ArtifactRepositoryPort
from grafy_core.ports.uploads import UploadRepositoryPort
from sqlalchemy import (
    CursorResult,
    and_,
    delete,
    func,
    or_,
    select,
    update,
)
from sqlalchemy.dialects.postgresql import insert as postgresql_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncSession

from grafy_persistence import schema


class SqlArtifactRepository(ArtifactRepositoryPort):
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    @override
    async def add(self, artifact: ArtifactObject) -> None:
        self._session.add(artifact)

    @override
    async def add_if_absent(self, artifact: ArtifactObject) -> bool:
        dialect_name = self._session.get_bind().dialect.name
        if dialect_name == "sqlite":
            insert_statement = sqlite_insert(schema.artifact_objects)
        elif dialect_name == "postgresql":
            insert_statement = postgresql_insert(schema.artifact_objects)
        else:
            raise NotImplementedError(
                "Artifact add_if_absent requires SQLite or PostgreSQL; "
                f"received dialect {dialect_name!r}"
            )
        row = {
            column.name: getattr(artifact, column.name)
            for column in schema.artifact_objects.columns
        }
        # A Core insert does not autoflush. Flushing first puts pending ORM rows,
        # this id included, ahead of the insert, and makes a failure among them
        # raise here rather than pass for this id's conflict.
        await self._session.flush()
        result = cast(
            CursorResult[tuple[object, ...]],
            await self._session.execute(
                insert_statement.values(row).on_conflict_do_nothing(
                    index_elements=[schema.artifact_objects.c.id]
                )
            ),
        )
        return result.rowcount == 1

    @override
    async def get(
        self,
        workspace_id: UUID,
        artifact_id: UUID,
    ) -> ArtifactObject | None:
        return await self._session.scalar(
            select(ArtifactObject).where(
                schema.artifact_objects.c.workspace_id == workspace_id,
                schema.artifact_objects.c.id == artifact_id,
            )
        )

    @override
    async def get_many(
        self,
        workspace_id: UUID,
        artifact_ids: Collection[UUID],
    ) -> dict[UUID, ArtifactObject]:
        if not artifact_ids:
            return {}
        result = await self._session.scalars(
            select(ArtifactObject).where(
                schema.artifact_objects.c.id.in_(set(artifact_ids)),
                schema.artifact_objects.c.workspace_id == workspace_id,
            )
        )
        return {artifact.id: artifact for artifact in result}

    @override
    async def get_source_names(
        self, workspace_id: UUID, artifact_ids: Collection[UUID]
    ) -> dict[UUID, str]:
        table = schema.artifact_objects
        names: dict[UUID, str] = {}
        # A mapped input can exceed the driver's bind parameter limit.
        for batch in batched(artifact_ids, 1000):
            rows = await self._session.execute(
                select(
                    table.c.id,
                    table.c.library_name,
                    table.c.library_provenance,
                    table.c.metadata,
                ).where(table.c.workspace_id == workspace_id, table.c.id.in_(batch))
            )
            for artifact_id, library_name, provenance, metadata in rows:
                name = artifact_source_name(library_name, provenance, metadata)
                if name:
                    names[artifact_id] = name
        return names

    @override
    async def remove(self, workspace_id: UUID, artifact: ArtifactObject) -> bool:
        # Core statements do not autoflush: an artifact added earlier in this
        # transaction must reach the table before it can be deleted from it.
        await self._session.flush()
        if artifact.workspace_id != workspace_id:
            return False
        table = schema.artifact_objects
        deleted = await self._session.scalar(
            delete(table)
            .where(
                table.c.workspace_id == workspace_id,
                table.c.id == artifact.id,
                table.c.bucket == artifact.bucket,
                table.c.object_key == artifact.object_key,
            )
            .returning(table.c.id)
        )
        return deleted is not None

    @override
    async def list_by_type(
        self,
        workspace_id: UUID,
        key: ArtifactTypeKey,
    ) -> list[ArtifactObject]:
        result = await self._session.scalars(
            select(ArtifactObject)
            .where(
                schema.artifact_objects.c.artifact_type == key.id,
                schema.artifact_objects.c.schema_version == key.schema_version,
                schema.artifact_objects.c.workspace_id == workspace_id,
            )
            .order_by(schema.artifact_objects.c.id.asc())
        )
        return list(result)

    @override
    async def list_library(self, workspace_id: UUID) -> list[ArtifactObject]:
        result = await self._session.scalars(
            select(ArtifactObject)
            .where(
                schema.artifact_objects.c.workspace_id == workspace_id,
                schema.artifact_objects.c.library_provenance.is_not(None),
            )
            .order_by(schema.artifact_objects.c.id.asc())
        )
        return list(result)

    async def object_has_other_references(
        self, *, bucket: str, object_key: str, except_artifact_id: UUID
    ) -> bool:
        """Protect legacy registrations across Workspaces, including case-insensitive stores."""
        await self._session.flush()
        objects = schema.artifact_objects
        shared = select(objects.c.id).where(
            objects.c.id != except_artifact_id,
            func.lower(objects.c.bucket) == bucket.lower(),
            func.lower(objects.c.object_key) == object_key.lower(),
        )
        return bool(await self._session.scalar(select(shared.exists())))

    @override
    async def count_artifacts_sharing_object(
        self,
        workspace_id: UUID,
        *,
        bucket: str,
        object_key: str,
        except_artifact_id: UUID,
    ) -> int:
        # Count artifacts added earlier in this transaction too.
        await self._session.flush()
        counted = (
            select(func.count())
            .select_from(schema.artifact_objects)
            .where(
                schema.artifact_objects.c.workspace_id == workspace_id,
                schema.artifact_objects.c.bucket == bucket,
                schema.artifact_objects.c.object_key == object_key,
                schema.artifact_objects.c.id != except_artifact_id,
            )
        )
        return int(await self._session.scalar(counted) or 0)


class SqlUploadRepository(UploadRepositoryPort):
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    @override
    async def add(self, upload: Upload) -> None:
        self._session.add(upload)

    @override
    async def get(
        self,
        workspace_id: UUID,
        upload_id: UUID,
    ) -> Upload | None:
        return await self._session.get(Upload, (workspace_id, upload_id))

    @override
    async def list_for_workspace(self, workspace_id: UUID) -> list[Upload]:
        result = await self._session.scalars(
            select(Upload)
            .where(schema.uploads.c.workspace_id == workspace_id)
            .order_by(
                schema.uploads.c.created_at.asc(),
                schema.uploads.c.upload_id.asc(),
            )
        )
        return list(result)

    @override
    async def finalize_if_pending(
        self,
        workspace_id: UUID,
        upload_id: UUID,
        *,
        actual_size: int,
        sha256: str,
        artifact_type: str,
        artifact_schema_version: int,
        artifact_id: UUID,
        completed_at: datetime,
        not_older_than: datetime,
    ) -> Upload | None:
        result = cast(
            CursorResult[tuple[object, ...]],
            await self._session.execute(
                update(schema.uploads)
                .where(
                    schema.uploads.c.workspace_id == workspace_id,
                    schema.uploads.c.upload_id == upload_id,
                    schema.uploads.c.status == UploadStatus.PENDING,
                    schema.uploads.c.created_at >= not_older_than,
                )
                .values(
                    status=UploadStatus.READY,
                    actual_size=actual_size,
                    sha256=sha256,
                    artifact_type=artifact_type,
                    artifact_schema_version=artifact_schema_version,
                    artifact_id=artifact_id,
                    completed_at=completed_at,
                )
            ),
        )
        if result.rowcount != 1:
            return None
        self._session.expire_all()
        return await self.get(workspace_id, upload_id)

    @override
    async def mark_terminal_if_pending(
        self,
        workspace_id: UUID,
        upload_id: UUID,
        *,
        status: UploadStatus,
    ) -> Upload | None:
        if status not in {UploadStatus.FAILED, UploadStatus.EXPIRED}:
            raise ValueError(
                f"Upload terminal transition requires failed or expired; got {status}"
            )
        result = cast(
            CursorResult[tuple[object, ...]],
            await self._session.execute(
                update(schema.uploads)
                .where(
                    schema.uploads.c.workspace_id == workspace_id,
                    schema.uploads.c.upload_id == upload_id,
                    schema.uploads.c.status == UploadStatus.PENDING,
                )
                .values(status=status)
            ),
        )
        if result.rowcount != 1:
            return None
        self._session.expire_all()
        return await self.get(workspace_id, upload_id)

    @override
    async def list_cleanup_candidates(
        self,
        *,
        pending_before: datetime,
        terminal_before: datetime,
        limit: int = 500,
    ) -> list[Upload]:
        result = await self._session.scalars(
            select(Upload)
            .where(
                or_(
                    and_(
                        schema.uploads.c.status == UploadStatus.PENDING,
                        schema.uploads.c.created_at < pending_before,
                    ),
                    and_(
                        schema.uploads.c.status.in_(
                            (UploadStatus.FAILED, UploadStatus.EXPIRED)
                        ),
                        schema.uploads.c.created_at < terminal_before,
                    ),
                )
            )
            .order_by(schema.uploads.c.created_at.asc())
            .limit(limit)
        )
        return list(result)

    @override
    async def delete_terminal(self, workspace_id: UUID, upload_id: UUID) -> bool:
        result = cast(
            CursorResult[tuple[object, ...]],
            await self._session.execute(
                delete(schema.uploads).where(
                    schema.uploads.c.workspace_id == workspace_id,
                    schema.uploads.c.upload_id == upload_id,
                    schema.uploads.c.status.in_(
                        (UploadStatus.FAILED, UploadStatus.EXPIRED)
                    ),
                )
            ),
        )
        return result.rowcount > 0
