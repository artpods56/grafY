"""Artifact writes that join a unit of work the caller owns."""

from dataclasses import dataclass
from uuid import UUID

from grafy_core.artifacts import ArtifactObject
from grafy_core.domain.errors import NotFoundError, ObjectAlreadyExistsError
from grafy_core.ports.artifacts import UnitOfWorkPort


@dataclass(frozen=True, slots=True)
class ReleasedObject:
    """Stored bytes no artifact in the Workspace points at once the delete commits."""

    bucket: str
    object_key: str


class ArtifactMutations:
    """Add, register and delete artifacts through the caller's entered unit of work.

    Each method writes through the unit of work it is handed and leaves the
    transaction to whoever opened it: nothing here commits, rolls back or does
    file storage I/O. A Review, upload or Library write can then put the artifact
    and its own rows in one transaction, and only that owner decides whether it
    commits. Files are written before the transaction opens and deleted after it
    commits.
    """

    async def add(self, uow: UnitOfWorkPort, artifact: ArtifactObject) -> None:
        """Append an artifact with a fresh id."""
        await uow.artifacts.add(artifact)

    async def add_if_absent(
        self, uow: UnitOfWorkPort, artifact: ArtifactObject
    ) -> ArtifactObject:
        """Append an artifact whose id its content decides, at most once.

        Returns the stored row: this artifact when it was inserted, otherwise
        the one already stored under its id, including one a concurrent writer
        committed first. An id held by another Workspace is a conflict, never a
        row to hand back.
        """
        # Reading first keeps a repeat a read: an insert attempt, even one that
        # does nothing, takes SQLite's write lock.
        existing = await uow.artifacts.get(artifact.workspace_id, artifact.id)
        if existing is not None:
            return existing
        if await uow.artifacts.add_if_absent(artifact):
            return artifact
        existing = await uow.artifacts.get(artifact.workspace_id, artifact.id)
        if existing is None:
            raise ObjectAlreadyExistsError(f"Artifact already exists: {artifact.id}")
        return existing

    async def register(self, uow: UnitOfWorkPort, artifact: ArtifactObject) -> bool:
        """Append an artifact for stored bytes no other Workspace artifact names.

        False, and nothing appended, when another artifact in the Workspace is
        already stored at the same bucket and object key. Nothing in the schema
        enforces that uniqueness, so two registrations racing on one object can
        both succeed.
        """
        if artifact.bucket is None or artifact.object_key is None:
            raise ValueError("A registered artifact must name its stored object")
        shared = await uow.artifacts.count_artifacts_sharing_object(
            artifact.workspace_id,
            bucket=artifact.bucket,
            object_key=artifact.object_key,
            except_artifact_id=artifact.id,
        )
        if shared > 0:
            return False
        await uow.artifacts.add(artifact)
        return True

    async def delete(
        self, uow: UnitOfWorkPort, workspace_id: UUID, artifact: ArtifactObject
    ) -> ReleasedObject | None:
        """Remove an artifact and say whether its stored bytes are now unreferenced.

        The released object is the caller's to delete from storage, after the
        commit and only if the commit succeeded. None when the artifact is inline
        or another artifact in the Workspace still points at the same object.
        """
        if artifact.workspace_id != workspace_id:
            raise NotFoundError("Artifact", str(artifact.id))
        released: ReleasedObject | None = None
        if artifact.bucket is not None and artifact.object_key is not None:
            shared = await uow.artifacts.count_artifacts_sharing_object(
                workspace_id,
                bucket=artifact.bucket,
                object_key=artifact.object_key,
                except_artifact_id=artifact.id,
            )
            if shared == 0:
                released = ReleasedObject(artifact.bucket, artifact.object_key)
        if not await uow.artifacts.remove(workspace_id, artifact):
            raise NotFoundError("Artifact", str(artifact.id))
        return released


__all__ = ["ArtifactMutations", "ReleasedObject"]
