from collections.abc import Collection
from typing import Protocol
from uuid import UUID

from grafy_core.artifacts import ArtifactObject, ArtifactTypeKey
from grafy_core.ports.transactions import TransactionPort


class ArtifactRepositoryPort(Protocol):
    async def add(self, artifact: ArtifactObject) -> None: ...

    async def add_if_absent(self, artifact: ArtifactObject) -> bool:
        """Insert the artifact unless a row with its id already exists.

        True when this call inserted it. Only a conflict on the id is absorbed,
        whichever Workspace holds that id, and also when a concurrent
        transaction inserted it first. Any other failure raises, including one
        from writes already pending in the same transaction. The caller's object
        is not attached to the transaction: it is a value, not a tracked row.
        """
        ...

    async def get(
        self,
        workspace_id: UUID,
        artifact_id: UUID,
    ) -> ArtifactObject | None: ...

    async def get_many(
        self,
        workspace_id: UUID,
        artifact_ids: Collection[UUID],
    ) -> dict[UUID, ArtifactObject]: ...

    async def get_source_names(
        self, workspace_id: UUID, artifact_ids: Collection[UUID]
    ) -> dict[UUID, str]:
        """Named inputs in this Workspace, without loading their payloads."""
        ...

    async def remove(self, workspace_id: UUID, artifact: ArtifactObject) -> bool: ...

    async def list_by_type(
        self,
        workspace_id: UUID,
        key: ArtifactTypeKey,
    ) -> list[ArtifactObject]: ...

    async def list_library(self, workspace_id: UUID) -> list[ArtifactObject]: ...

    async def count_artifacts_sharing_object(
        self,
        workspace_id: UUID,
        *,
        bucket: str,
        object_key: str,
        except_artifact_id: UUID,
    ) -> int:
        """Count the workspace's other artifacts stored at the same object key.

        Stored content is addressed by digest, so two artifacts with identical
        bytes point at one object. The count is what says whether the object may
        be deleted with the artifact or has to stay for the others.
        """
        ...


class UnitOfWorkPort(TransactionPort, Protocol):
    @property
    def artifacts(self) -> ArtifactRepositoryPort: ...
