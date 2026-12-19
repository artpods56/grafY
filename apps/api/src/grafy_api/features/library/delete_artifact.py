from uuid import UUID

from grafy_core.domain.errors import LibraryArtifactInUseError, NotFoundError
from grafy_core.ports.library import LibraryUnitOfWorkPort
from grafy_core.ports.storage import FileStoragePort

from grafy_api.features.library.contracts import ArtifactRemoval


async def delete_artifact(
    uow: LibraryUnitOfWorkPort,
    *,
    workspace_id: UUID,
    artifact_id: UUID,
    artifact_removal: ArtifactRemoval,
    storage: FileStoragePort | None,
) -> None:
    async with uow:
        artifact = await uow.artifacts.get(workspace_id, artifact_id)
        if artifact is None or artifact.library_provenance is None:
            raise NotFoundError("Library artifact", str(artifact_id))
        titles = await uow.projects.titles_referencing_artifact(
            workspace_id, artifact_id
        )
        retained = await uow.results.artifact_is_referenced(workspace_id, artifact_id)
        if titles or retained:
            raise LibraryArtifactInUseError(
                artifact_id=artifact_id,
                project_ids=list(titles),
                project_titles=list(titles.values()),
                retained_result=retained,
            )
        await uow.library_folders.place(workspace_id, [artifact_id], None)
        released = await artifact_removal.delete(
            uow,
            workspace_id=workspace_id,
            artifact=artifact,
        )
        await uow.commit()
    if released is not None and storage is not None:
        try:
            await storage.delete(released.bucket, released.object_key)
        except FileNotFoundError:
            pass
