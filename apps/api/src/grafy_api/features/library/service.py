from collections.abc import Mapping
from datetime import UTC, datetime
from uuid import UUID

from grafy_core.artifacts import ArtifactTypeSpec, LibraryProvenance
from grafy_core.domain.errors import NotFoundError
from grafy_core.kernel.interface import PortResolver
from grafy_core.ports.library import LibraryUnitOfWorkPort
from grafy_core.ports.storage import FileStoragePort

from grafy_api.features.artifacts.contracts import (
    ArtifactExportFormatResponse,
    ArtifactSummaryResponse,
)
from grafy_api.features.library.contracts import (
    ArtifactContent,
    ArtifactRemoval,
    LibraryItemResponse,
    LibraryProvenanceResponse,
)
from grafy_api.features.library.delete_artifact import (
    delete_artifact as delete_artifact_workflow,
)
from grafy_api.features.library.items import LibraryItem
from grafy_api.features.library.save_from_instance import (
    save_from_instance as save_from_instance_workflow,
)


class LibraryService:
    """Save Workspace artifacts to the Library without changing their content."""

    def __init__(
        self,
        uow: LibraryUnitOfWorkPort,
        artifacts: ArtifactContent,
        artifact_types: Mapping[tuple[str, int], ArtifactTypeSpec],
        storage: FileStoragePort | None = None,
        *,
        artifact_removal: ArtifactRemoval,
        ports: PortResolver | None = None,
    ) -> None:
        self._uow = uow
        self._artifacts = artifacts
        self._artifact_types = artifact_types
        self._storage = storage
        self._artifact_removal = artifact_removal
        # Needed to find a saved step's instance in a Project that calls Graphs.
        self._ports = ports

    async def list_items(self, workspace_id: UUID) -> list[LibraryItemResponse]:
        async with self._uow as uow:
            artifacts = await uow.artifacts.list_library(workspace_id)
            placements = await uow.library_folders.placements(workspace_id)
        items = [
            LibraryItem(artifact, artifact.library_provenance)
            for artifact in artifacts
            if artifact.library_provenance is not None
        ]
        items.sort(
            key=lambda item: (item.provenance.saved_at, str(item.artifact.id)),
            reverse=True,
        )
        return [
            self._present(item, folder_id=placements.get(item.artifact.id))
            for item in items
        ]

    async def save_from_instance(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str,
        node_id: str,
        result_fingerprint: str,
        output_port: str,
        name: str,
        call_path: tuple[str, ...] = (),
        map_index: int | None = None,
        item_index: int | None = None,
    ) -> LibraryItemResponse:
        return await save_from_instance_workflow(
            self._uow,
            record=self._record,
            ports=self._ports,
            workspace_id=workspace_id,
            project_id=project_id,
            graph_id=graph_id,
            node_id=node_id,
            result_fingerprint=result_fingerprint,
            output_port=output_port,
            name=name,
            call_path=call_path,
            map_index=map_index,
            item_index=item_index,
        )

    async def save_uploaded(
        self, *, workspace_id: UUID, artifact_id: UUID, original_filename: str
    ) -> LibraryItemResponse:
        return await self._record(
            workspace_id,
            artifact_id,
            LibraryProvenance.from_upload(
                saved_at=datetime.now(UTC), original_filename=original_filename
            ),
        )

    async def save_artifact(
        self, *, workspace_id: UUID, artifact_id: UUID, name: str
    ) -> LibraryItemResponse:
        return await self._record(
            workspace_id,
            artifact_id,
            LibraryProvenance.from_authored(saved_at=datetime.now(UTC), name=name),
        )

    async def _record(
        self, workspace_id: UUID, artifact_id: UUID, provenance: LibraryProvenance
    ) -> LibraryItemResponse:
        async with self._uow as uow:
            artifact = await uow.artifacts.get(workspace_id, artifact_id)
            if artifact is None:
                raise NotFoundError("Artifact", str(artifact_id))
            placements = await uow.library_folders.placements(workspace_id)
            if artifact.library_provenance is None:
                artifact.library_provenance = provenance
                await uow.commit()
            return self._present(
                LibraryItem(artifact, artifact.library_provenance),
                folder_id=placements.get(artifact_id),
            )

    async def rename_artifact(
        self, *, workspace_id: UUID, artifact_id: UUID, name: str
    ) -> LibraryItemResponse:
        """Give a Library item a new name, leaving its frozen provenance as it was.

        Only an artifact this Workspace saved to its Library can be renamed: one
        that is missing, belongs to another Workspace or was never saved is not
        found, as for a delete.
        """

        async with self._uow as uow:
            artifact = await uow.artifacts.get(workspace_id, artifact_id)
            if artifact is None or artifact.library_provenance is None:
                raise NotFoundError("Library artifact", str(artifact_id))
            artifact.library_name = name
            placements = await uow.library_folders.placements(workspace_id)
            await uow.commit()
            return self._present(
                LibraryItem(artifact, artifact.library_provenance),
                folder_id=placements.get(artifact_id),
            )

    async def delete_artifact(self, *, workspace_id: UUID, artifact_id: UUID) -> None:
        await delete_artifact_workflow(
            self._uow,
            workspace_id=workspace_id,
            artifact_id=artifact_id,
            artifact_removal=self._artifact_removal,
            storage=self._storage,
        )

    def _present(
        self, item: LibraryItem, *, folder_id: UUID | None = None
    ) -> LibraryItemResponse:
        artifact = item.artifact
        # A rename wins over the name the provenance was saved with.
        name = artifact.library_name or item.provenance.name
        if not name:
            for key in ("download_name", "source_name"):
                value = artifact.metadata.get(key)
                if isinstance(value, str) and value.strip():
                    name = value.strip()
                    break
            else:
                spec = self._artifact_types.get(
                    (artifact.artifact_type, artifact.schema_version)
                )
                name = (
                    spec.title
                    if spec
                    else f"{artifact.artifact_type}@{artifact.schema_version}"
                )
        return LibraryItemResponse(
            artifact=ArtifactSummaryResponse(
                artifact_id=artifact.id,
                artifact_type=artifact.artifact_type,
                schema_version=artifact.schema_version,
                content_type=artifact.content_type,
                byte_size=artifact.byte_size,
                sha256=artifact.sha256,
                content_url=f"./artifacts/{artifact.id}/content",
                download_formats=[
                    ArtifactExportFormatResponse(
                        format=export_format.format,
                        content_type=export_format.content_type,
                        filename=export_format.filename,
                    )
                    for export_format in self._artifacts.export_formats(artifact)
                ],
                metadata=artifact.metadata,
            ),
            name=name,
            provenance=LibraryProvenanceResponse.model_validate(
                item.provenance.model_dump()
            ),
            folder_id=folder_id,
        )
