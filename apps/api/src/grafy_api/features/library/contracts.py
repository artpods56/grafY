"""Leaf service contracts used by Library."""

from datetime import datetime
from typing import Protocol, Self
from uuid import UUID

from grafy_core.artifacts import ArtifactExportFormat, ArtifactObject, LibraryProvenance
from grafy_core.domain.library import LibraryFolder
from grafy_core.ports.uploads import UploadUnitOfWorkPort

from grafy_api.features.artifacts.contracts import (
    ArtifactSummaryResponse,
    ReleasedObject,
)
from grafy_api.shared.http_models import ApiResponse


class LibraryProvenanceResponse(LibraryProvenance):
    pass


class LibraryItemResponse(ApiResponse):
    artifact: ArtifactSummaryResponse
    name: str
    provenance: LibraryProvenanceResponse
    folder_id: UUID | None = None


class LibraryFolderResponse(ApiResponse):
    """One row of the Library tree. ``parent_id`` of ``null`` is the root."""

    folder_id: UUID
    workspace_id: UUID
    parent_id: UUID | None
    name: str
    created_at: datetime
    updated_at: datetime

    @classmethod
    def from_folder(cls, folder: LibraryFolder) -> Self:
        return cls(
            folder_id=folder.id,
            workspace_id=folder.workspace_id,
            parent_id=folder.parent_id,
            name=folder.name,
            created_at=folder.created_at,
            updated_at=folder.updated_at,
        )


class ArtifactContent(Protocol):
    def export_formats(
        self, artifact: ArtifactObject
    ) -> list[ArtifactExportFormat]: ...


class ArtifactRemoval(Protocol):
    async def delete(
        self, uow: UploadUnitOfWorkPort, workspace_id: UUID, artifact: ArtifactObject
    ) -> ReleasedObject | None: ...
