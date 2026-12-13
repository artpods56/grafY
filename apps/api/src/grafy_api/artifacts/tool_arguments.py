"""Content-addressed inline arguments shared by Agents and live tool calls."""

from uuid import UUID, uuid5

from grafy_core.artifacts import ArtifactObject, ArtifactRef, ArtifactTypeKey
from grafy_core.domain.errors import ObjectAlreadyExistsError
from grafy_core.ports.artifacts import UnitOfWorkPort
from grafy_core.runtime.artifact_values import EncodedArtifact

ARGUMENT_ARTIFACT_NAMESPACE = UUID("6d7f4d10-1a2b-4c3d-8e4f-5a6b7c8d9e01")


async def store_tool_argument(
    uow: UnitOfWorkPort,
    workspace_id: UUID,
    key: ArtifactTypeKey,
    encoded: EncodedArtifact,
    *,
    written_by: str,
) -> ArtifactRef:
    """Store a validated inline payload under the identity its origin contributes."""
    if encoded.inline_payload is None or encoded.stored is not None:
        raise ValueError("A tool argument must be inline JSON")
    artifact_id = uuid5(
        ARGUMENT_ARTIFACT_NAMESPACE,
        f"{workspace_id}:{key.id}@{key.schema_version}:{encoded.sha256}",
    )
    existing = await uow.artifacts.get(workspace_id, artifact_id)
    if existing is not None:
        return existing.ref()
    artifact = ArtifactObject(
        id=artifact_id,
        workspace_id=workspace_id,
        artifact_type=key.id,
        schema_version=key.schema_version,
        content_type=encoded.content_type,
        storage_backend="inline",
        inline_payload=encoded.inline_payload,
        byte_size=encoded.byte_size,
        sha256=encoded.sha256,
        metadata={"written_by": written_by},
    )
    try:
        await uow.artifacts.add(artifact)
        await uow.commit()
    except ObjectAlreadyExistsError:
        # A concurrent writer won with the same Workspace, type and content.
        await uow.rollback()
    return artifact.ref()
