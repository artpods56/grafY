import asyncio
import json
from collections.abc import Callable, Mapping
from copy import deepcopy
from datetime import UTC, datetime
from typing import Literal, cast
from uuid import UUID

from grafy_core.artifacts import (
    ArtifactObject,
    ArtifactRef,
    ArtifactTypeSpec,
    JsonObject,
)
from grafy_core.domain.errors import NotFoundError
from grafy_core.ports.artifacts import UnitOfWorkPort
from grafy_core.ports.storage import FileStoragePort
from grafy_core.raster.transforms import VIRTUAL_RASTER, VirtualRaster
from grafy_core.contracts.ocr import TiffPageOpener
from grafy_core.nodes.context import UserFacingNodeError
from grafy_core.runtime.artifact_values import (
    ArtifactFiles,
    ArtifactValues,
    EncodedArtifact,
    StoredArtifact,
    encode_inline_payload,
)
from grafy_core.runtime.resolvers import ResolutionError
from jsonschema import Draft202012Validator, FormatChecker
from jsonschema.exceptions import ValidationError as JsonSchemaValidationError
from pydantic import BaseModel, TypeAdapter, ValidationError

from grafy_api.features.artifacts.contracts import (
    PreparedArtifact,
    artifact_payload_schema,
    is_artifact_authorable,
)
from grafy_api.features.artifacts.errors import InvalidArtifactPayloadError
from grafy_api.features.artifacts.mutations import ArtifactMutations
from grafy_api.features.artifacts.tool_arguments import store_tool_argument

MAX_INLINE_TOOL_ARGUMENT_BYTES = 1_024 * 1_024

# Metadata only this service writes. A caller's extra metadata never supplies them,
# even when the matching argument is absent.
_RESERVED_METADATA = frozenset(
    {
        "authored_by",
        "authored_by_user_id",
        "created_at",
        "title",
        "derived_from_artifact_id",
    }
)

_REFERENCE_LIST = TypeAdapter(list[ArtifactRef])


def _payload_references(
    spec: ArtifactTypeSpec, payload: JsonObject
) -> list[ArtifactRef]:
    refs: list[ArtifactRef] = []
    for contract in spec.references:
        value: object = payload
        for segment in contract.path:
            if not isinstance(value, Mapping):
                value = None
                break
            value = cast(Mapping[object, object], value).get(segment)
        if value is None:
            continue
        path = ".".join(contract.path)
        try:
            found = (
                [ArtifactRef.model_validate(value)]
                if contract.shape == "one"
                else _REFERENCE_LIST.validate_python(value)
            )
        except ValidationError as exc:
            raise InvalidArtifactPayloadError(
                f"Invalid artifact reference at {path}"
            ) from exc
        for ref in found:
            if ref.key() != contract.target:
                raise InvalidArtifactPayloadError(
                    f"Reference at {path} must be "
                    f"{contract.target.id}@{contract.target.schema_version}"
                )
        refs.extend(found)
    return refs


async def _check_references(
    uow: UnitOfWorkPort,
    workspace_id: UUID,
    refs: list[ArtifactRef],
    derived_from_artifact_id: UUID | None = None,
) -> None:
    required_ids = {ref.artifact_id for ref in refs}
    if derived_from_artifact_id is not None:
        required_ids.add(derived_from_artifact_id)
    if not required_ids:
        return
    targets = await uow.artifacts.get_many(workspace_id, required_ids)
    for artifact_id in required_ids - targets.keys():
        raise NotFoundError("Artifact", str(artifact_id))
    for ref in refs:
        target = targets[ref.artifact_id].ref()
        if target.key() != ref.key() or (
            ref.content_hash is not None and target.content_hash != ref.content_hash
        ):
            raise InvalidArtifactPayloadError(
                f"Reference to artifact {ref.artifact_id} does not "
                "match its stored type or content hash"
            )


class ArtifactAuthoringService:
    """Validate a JSON document and append an artifact in its Workspace."""

    def __init__(
        self,
        uow: UnitOfWorkPort,
        storage: FileStoragePort,
        artifact_types: Mapping[tuple[str, int], ArtifactTypeSpec],
        values: ArtifactValues,
        *,
        bucket: str,
        storage_backend: str,
        open_page: TiffPageOpener | None = None,
    ) -> None:
        self._uow = uow
        self._storage = storage
        self._artifact_types = artifact_types
        self._values = values
        self._bucket = bucket
        self._open_page = open_page
        self._storage_backend = storage_backend

    def _validate_payload(
        self,
        artifact_type: str,
        schema_version: int,
        payload: JsonObject,
        *,
        inline_tool: bool = False,
    ) -> tuple[ArtifactTypeSpec, list[ArtifactRef]]:
        spec = self._artifact_types.get((artifact_type, schema_version))
        label = f"{artifact_type}@{schema_version}"
        if spec is None or not is_artifact_authorable(spec):
            raise InvalidArtifactPayloadError(f"{label} cannot be authored as JSON")

        if inline_tool and spec.bundle.format != "inline-json":
            raise InvalidArtifactPayloadError("Tool arguments require inline JSON")

        try:
            # Bound tool input before schema validation or running a type's resolver.
            content = json.dumps(
                payload, allow_nan=False, ensure_ascii=False, separators=(",", ":")
            ).encode("utf-8")
        except (ValueError, TypeError) as exc:
            raise InvalidArtifactPayloadError(
                f"Invalid JSON payload for {label}"
            ) from exc
        if inline_tool and len(content) > MAX_INLINE_TOOL_ARGUMENT_BYTES:
            raise InvalidArtifactPayloadError("Inline tool argument exceeds 1 MiB")
        try:
            validate = cast(
                Callable[[object], None],
                Draft202012Validator(
                    artifact_payload_schema(spec), format_checker=FormatChecker()
                ).validate,
            )
            validate(payload)
        except JsonSchemaValidationError as exc:
            raise InvalidArtifactPayloadError(
                f"Invalid {label} payload at {exc.json_path}: {exc.message}"
            ) from exc
        refs = _payload_references(spec, payload)
        if spec.key == VIRTUAL_RASTER.key:
            try:
                raster = VirtualRaster.model_validate(payload)
            except ValidationError as exc:
                raise InvalidArtifactPayloadError(
                    f"Invalid virtual raster: {exc}"
                ) from exc
            refs.extend(mask.features for mask in raster.masks)
        return spec, refs

    async def tool_argument(
        self,
        workspace_id: UUID,
        *,
        artifact_type: str,
        schema_version: int,
        payload: JsonObject,
    ) -> ArtifactRef:
        """Validate like JSON authoring, but only admit bounded inline values."""
        spec, refs = await asyncio.to_thread(
            self._validate_payload,
            artifact_type,
            schema_version,
            payload,
            inline_tool=True,
        )
        artifact = ArtifactObject(
            workspace_id=workspace_id,
            artifact_type=artifact_type,
            schema_version=schema_version,
            storage_backend="inline",
            content_type="application/json",
        )
        encoded = await self._encode(spec, artifact, payload)
        async with self._uow as uow:
            await _check_references(uow, workspace_id, refs)
            ref = await store_tool_argument(
                uow, workspace_id, spec.key, encoded, written_by="live_tool_call"
            )
            await uow.commit()
        return ref

    async def create(
        self,
        workspace_id: UUID,
        *,
        artifact_type: str,
        schema_version: int,
        payload: JsonObject,
        author_id: UUID,
        authored_by: Literal["user", "agent"],
        derived_from_artifact_id: UUID | None = None,
        title: str | None = None,
        extra_metadata: JsonObject | None = None,
    ) -> tuple[ArtifactObject, datetime]:
        prepared = await self.prepare(
            workspace_id,
            artifact_type=artifact_type,
            schema_version=schema_version,
            payload=payload,
            author_id=author_id,
            authored_by=authored_by,
            derived_from_artifact_id=derived_from_artifact_id,
            title=title,
            extra_metadata=extra_metadata,
        )
        # A failed commit leaves any files `prepare` stored. They are addressed
        # by digest and another artifact may already point at the same object,
        # so deleting them here could break that artifact.
        async with self._uow as uow:
            artifact = await self.append(uow, prepared)
            await uow.commit()
        return artifact, prepared.created_at

    async def prepare(
        self,
        workspace_id: UUID,
        *,
        artifact_type: str,
        schema_version: int,
        payload: JsonObject,
        author_id: UUID,
        authored_by: Literal["user", "agent"],
        derived_from_artifact_id: UUID | None = None,
        title: str | None = None,
        extra_metadata: JsonObject | None = None,
    ) -> PreparedArtifact:
        """Validate and encode an authored artifact, writing its files if it has any.

        No unit of work is open while files are written. References are checked
        before encoding, so a payload naming a missing artifact stores nothing.
        """
        payload = deepcopy(payload)
        # Schema validation of a large document would stall the event loop.
        spec, refs = await asyncio.to_thread(
            self._validate_payload, artifact_type, schema_version, payload
        )
        if refs or derived_from_artifact_id is not None:
            async with self._uow as uow:
                await _check_references(
                    uow, workspace_id, refs, derived_from_artifact_id
                )

        created_at = datetime.now(UTC)
        metadata: JsonObject = {
            key: deepcopy(value)
            for key, value in (extra_metadata or {}).items()
            if key not in _RESERVED_METADATA
        }
        metadata["authored_by"] = authored_by
        metadata["authored_by_user_id"] = str(author_id)
        metadata["created_at"] = created_at.isoformat()
        if title is not None:
            metadata["title"] = title
        if derived_from_artifact_id is not None:
            metadata["derived_from_artifact_id"] = str(derived_from_artifact_id)

        artifact = ArtifactObject(
            workspace_id=workspace_id,
            artifact_type=artifact_type,
            schema_version=schema_version,
            storage_backend="inline",
            content_type="application/json",
            metadata=metadata,
        )
        encoded = await self._encode(spec, artifact, payload)
        if encoded.stored is not None:
            artifact.storage_backend = self._storage_backend
            artifact.bucket = encoded.stored.bucket
            artifact.object_key = encoded.stored.path
        artifact.inline_payload = encoded.inline_payload
        artifact.content_type = encoded.content_type
        artifact.byte_size = encoded.byte_size
        artifact.sha256 = encoded.sha256
        artifact.metadata.update(encoded.metadata)
        return PreparedArtifact(
            artifact=artifact,
            created_at=created_at,
            references=tuple(refs),
            derived_from_artifact_id=derived_from_artifact_id,
        )

    async def append(
        self, uow: UnitOfWorkPort, prepared: PreparedArtifact
    ) -> ArtifactObject:
        """Append a prepared artifact through the caller's entered unit of work.

        Its references are checked again in this transaction. The caller commits;
        after a failed commit the same prepared artifact can be appended again.
        """
        artifact = prepared.artifact
        await _check_references(
            uow,
            artifact.workspace_id,
            list(prepared.references),
            prepared.derived_from_artifact_id,
        )
        await ArtifactMutations().add(uow, artifact)
        return artifact

    async def _encode(
        self, spec: ArtifactTypeSpec, artifact: ArtifactObject, payload: JsonObject
    ) -> EncodedArtifact:
        label = f"{spec.key.id}@{spec.key.schema_version}"
        if spec.key == VIRTUAL_RASTER.key:
            raster = VirtualRaster.model_validate(payload)
            if raster.window is not None:
                if self._open_page is None:
                    raise InvalidArtifactPayloadError(
                        "TIFF page validation is unavailable"
                    )
                try:
                    page = await self._open_page(
                        artifact.workspace_id,
                        raster.source.artifact_id,
                        page=raster.window.page,
                    )
                    raster.validate_page(
                        width=page.width, height=page.height, source_ref=page.source_ref
                    )
                except UserFacingNodeError as exc:
                    raise InvalidArtifactPayloadError(str(exc)) from exc
        declaration = self._values.declaration_for(spec.key)
        if spec.bundle.format == "inline-json":
            artifact.inline_payload = payload
            if declaration is not None:
                try:
                    _ = await declaration.resolve(
                        StoredArtifact(artifact, self._storage)
                    )
                except (ResolutionError, ValueError) as exc:
                    raise InvalidArtifactPayloadError(
                        f"Invalid {label} payload: {exc}"
                    ) from exc
            return encode_inline_payload(payload)

        if declaration is None or not issubclass(declaration.value_type, BaseModel):
            raise InvalidArtifactPayloadError(f"{label} has no JSON writer")
        try:
            value = declaration.value_type.model_validate(payload)
        except ValidationError as exc:
            raise InvalidArtifactPayloadError(
                f"Invalid {label} payload: {exc}"
            ) from exc
        return await declaration.write(
            value, ArtifactFiles(self._storage, self._bucket, artifact.workspace_id)
        )
