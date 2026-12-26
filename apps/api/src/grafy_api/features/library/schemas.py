from typing import Annotated
from uuid import UUID

from pydantic import Field, StringConstraints

from grafy_api.features.library.contracts import (
    LibraryFolderResponse,
    LibraryItemResponse,
)
from grafy_api.shared.http_models import ApiResponse

BoundedNodeId = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=255),
]
BoundedFilename = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=255),
]
# The domain trims and bounds a folder name too; this only rejects a request the
# service could never satisfy, before it opens a transaction.
BoundedFolderName = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=160),
]
BoundedLibraryName = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=160),
]


class LibraryListResponse(ApiResponse):
    items: list[LibraryItemResponse]


class SaveInstanceArtifactRequest(ApiResponse):
    """One result item to keep. The Graph its step belongs to is read off the canvas."""

    project_id: UUID
    call_path: tuple[BoundedNodeId, ...] = ()
    node_id: BoundedNodeId
    map_index: int | None = Field(default=None, ge=0)
    result_fingerprint: str = Field(pattern=r"^[0-9a-f]{64}$")
    output_port: BoundedNodeId
    item_index: int | None = Field(default=None, ge=0)
    name: BoundedLibraryName


class SaveUploadedArtifactRequest(ApiResponse):
    artifact_id: UUID
    original_filename: BoundedFilename


class SaveArtifactRequest(ApiResponse):
    artifact_id: UUID
    name: BoundedLibraryName


class RenameLibraryArtifactRequest(ApiResponse):
    """A Library item's new name. Names may repeat: the artifact is the identity."""

    name: BoundedLibraryName


class LibraryFolderListResponse(ApiResponse):
    folders: list[LibraryFolderResponse]


class CreateLibraryFolderRequest(ApiResponse):
    """Make a folder. ``parent_id: null`` makes it a root folder."""

    name: BoundedFolderName
    parent_id: UUID | None


class RenameLibraryFolderRequest(ApiResponse):
    name: BoundedFolderName


class MoveLibraryFolderRequest(ApiResponse):
    """Move a folder. ``parent_id: null`` moves it to the root."""

    parent_id: UUID | None


class MoveLibraryArtifactsRequest(ApiResponse):
    """File every listed artifact in ``folder_id``, or unfile them when null."""

    artifact_ids: list[UUID] = Field(min_length=1, max_length=200)
    folder_id: UUID | None
