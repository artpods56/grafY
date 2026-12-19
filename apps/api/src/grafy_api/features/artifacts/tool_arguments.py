"""Content-addressed inline arguments shared by Agents and live tool calls."""

from uuid import UUID, uuid5

from grafy_core.artifacts import ArtifactObject, ArtifactRef, ArtifactTypeKey
from grafy_core.ports.artifacts import UnitOfWorkPort
from grafy_core.runtime.artifact_values import EncodedArtifact

from grafy_api.features.artifacts.mutations import ArtifactMutations

ARGUMENT_ARTIFACT_NAMESPACE = UUID("6d7f4d10-1a2b-4c3d-8e4f-5a6b7c8d9e01")


async def store_tool_argument(
    uow: UnitOfWorkPort,
    workspace_id: UUID,
    key: ArtifactTypeKey,
    encoded: EncodedArtifact,
    *,
    written_by: str,
) -> ArtifactRef:
    """Add a validated inline payload under the identity its content gives it.

    Writes through the caller's entered unit of work and leaves the commit to
    the caller. Equal content in one Workspace is one artifact, also when two
    writers race to add it.
    """
    if encoded.inline_payload is None or encoded.stored is not None:
        raise ValueError("A tool argument must be inline JSON")
    artifact_id = uuid5(
        ARGUMENT_ARTIFACT_NAMESPACE,
        f"{workspace_id}:{key.id}@{key.schema_version}:{encoded.sha256}",
    )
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
    stored = await ArtifactMutations().add_if_absent(uow, artifact)
    return stored.ref()
