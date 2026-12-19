"""Artifact writes that join a unit of work the caller owns."""

from typing import Protocol, runtime_checkable
from uuid import UUID

from grafy_core.artifacts import ArtifactObject
from grafy_core.domain.errors import NotFoundError, ObjectAlreadyExistsError
from grafy_core.domain.uploads import UploadStatus
from grafy_core.ports.artifacts import UnitOfWorkPort
from grafy_core.ports.uploads import UploadUnitOfWorkPort

from grafy_api.features.artifacts.contracts import (
    ReleasedObject,
    upload_id_in_object_key,
)


@runtime_checkable
class ObjectReferences(Protocol):
    """Only repositories that can rule out other owners may release upload bytes.

    This storage-level check deliberately reveals no Workspace or artifact ids.
    """

    async def object_has_other_references(
        self, *, bucket: str, object_key: str, except_artifact_id: UUID
    ) -> bool: ...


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
        both succeed. Storage loses nothing by it: a registered object is never
        deleted online, see `delete`.
        """
        if artifact.bucket is None or artifact.object_key is None:
            raise ValueError("A registered artifact must name its stored object")
        if upload_id_in_object_key(artifact.object_key) is not None:
            raise ValueError("An upload key cannot be registered as a stored artifact")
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
        self, uow: UploadUnitOfWorkPort, workspace_id: UUID, artifact: ArtifactObject
    ) -> ReleasedObject | None:
        """Remove an artifact and say whether its stored bytes may be reclaimed now.

        The released object is the caller's to delete from storage, after the
        commit and only if the commit succeeded. Only an upload's own object is
        released: the READY upload row names this artifact and that key, no
        other upload can write it, and registering stored objects refuses the
        key. Every other stored object stays where it is, inline content has
        none.

        No check in this transaction can see the other writers coming. Runs,
        authoring and Reviews store digest-addressed bytes before the row that
        names them exists, and the operator CLI can register pre-stored
        objects, so a row naming the same object can commit after this delete
        does. Reclaiming such bytes needs a sweep while no writer runs.
        """
        if artifact.workspace_id != workspace_id:
            raise NotFoundError("Artifact", str(artifact.id))
        released = await _own_upload_object(uow, artifact)
        if not await uow.artifacts.remove(workspace_id, artifact):
            raise NotFoundError("Artifact", str(artifact.id))
        return released


async def _own_upload_object(
    uow: UploadUnitOfWorkPort, artifact: ArtifactObject
) -> ReleasedObject | None:
    """The object this artifact's own READY upload stored, if it has one."""
    if artifact.bucket is None or artifact.object_key is None:
        return None
    upload_id = upload_id_in_object_key(artifact.object_key)
    if upload_id is None:
        return None
    upload = await uow.uploads.get(artifact.workspace_id, upload_id)
    if upload is None or upload.status is not UploadStatus.READY:
        return None
    if upload.artifact_id != artifact.id:
        return None
    if upload.bucket != artifact.bucket or upload.object_key != artifact.object_key:
        return None
    # Legacy CLI registrations could name an upload in any Workspace.
    references = uow.artifacts
    if not isinstance(references, ObjectReferences):
        return None
    if await references.object_has_other_references(
        bucket=artifact.bucket,
        object_key=artifact.object_key,
        except_artifact_id=artifact.id,
    ):
        return None
    return ReleasedObject(artifact.bucket, artifact.object_key)


__all__ = ["ArtifactMutations"]
