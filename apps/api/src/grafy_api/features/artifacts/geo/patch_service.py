"""Derive a patched copy of a GeoJSON feature collection.

A patch never changes its base artifact. It is checked completely, committed as a
new artifact, and only then returned, so a failed validation cannot leave a partial
result behind.
"""

import asyncio
from typing import Literal, cast
from uuid import UUID

from grafy_core.artifacts import ArtifactObject, JsonObject
from grafy_core.artifacts.collections import JSON_COLLECTIONS_STORAGE_FORMAT
from grafy_core.domain.errors import NotFoundError
from grafy_core.domain.identity import WorkspaceAccess, WorkspaceCapability
from grafy_core.ports.artifacts import UnitOfWorkPort
from grafy_core.ports.storage import FileStoragePort
from grafy_core.spatial.contracts import (
    GeoFeatureCollection,
    GeoFeatureCollectionPayload,
)
from grafy_core.spatial.storage import load_feature_collection
from pydantic import ValidationError

from grafy_api.features.artifacts.authoring import ArtifactAuthoringService
from grafy_api.features.artifacts.errors import (
    GeoContentConflictError,
    GeoPatchLimitExceededError,
    InvalidGeoPatchError,
)
from grafy_api.features.artifacts.geo.contracts import GeoFeatureManifestMetadata
from grafy_api.features.artifacts.geo.feature_data import GEO_FEATURE_DRAW_MAX_BYTES
from grafy_api.features.artifacts.geo.patch_contracts import (
    GeoPatchReceipt,
    PatchGeoFeaturesRequest,
)
from grafy_api.features.artifacts.geo.patching import (
    GeoPatchOutcome,
    apply_geo_patch,
)
from grafy_api.features.artifacts.geo.sources import (
    GEO_FEATURE_COLLECTION_ARTIFACT_TYPE,
    feature_count,
)
from grafy_api.shared.failures import ArtifactContentUnavailableError

MAX_PATCHED_GEO_PAYLOAD_BYTES = 4 * 1024 * 1024


class ArtifactGeoPatchService:
    """Patch a feature collection into a new immutable artifact, as the caller."""

    def __init__(
        self,
        uow: UnitOfWorkPort,
        storage: FileStoragePort,
        authoring: ArtifactAuthoringService,
    ) -> None:
        self._uow = uow
        self._storage = storage
        self._authoring = authoring

    async def patch(
        self,
        access: WorkspaceAccess,
        artifact_id: UUID,
        request: PatchGeoFeaturesRequest,
        *,
        authored_by: Literal["user", "agent"],
    ) -> GeoPatchReceipt:
        access.require(WorkspaceCapability.EDIT_PROJECT)
        access.require(WorkspaceCapability.VIEW_ARTIFACTS)
        base = await self._artifact(access, artifact_id)
        _require_patchable(base)
        if request.expected_content_hash not in (None, base.sha256):
            raise GeoContentConflictError(
                f"Artifact {base.id} has content hash {base.sha256}, "
                f"not {request.expected_content_hash}"
            )
        if base.byte_size is not None and base.byte_size > GEO_FEATURE_DRAW_MAX_BYTES:
            raise GeoPatchLimitExceededError(
                f"Artifact {base.id} is {base.byte_size} bytes; "
                f"the patch limit is {GEO_FEATURE_DRAW_MAX_BYTES}"
            )

        try:
            loaded = await load_feature_collection(
                base,
                self._storage,
                feature_count=feature_count(base),
                metadata_type=GeoFeatureManifestMetadata,
                payload_type=GeoFeatureCollectionPayload,
            )
        except ArtifactContentUnavailableError:
            raise
        except Exception as exc:
            raise ArtifactContentUnavailableError(
                f"Could not load the features of artifact {base.id}"
            ) from exc
        outcome, collection, payload = await asyncio.to_thread(
            _patched_collection,
            loaded.payload.features,
            request,
            loaded.payload.source_name,
        )

        created, created_at = await self._authoring.create(
            access.workspace_id,
            artifact_type=base.artifact_type,
            schema_version=base.schema_version,
            payload=payload,
            author_id=access.actor.user_id,
            authored_by=authored_by,
            derived_from_artifact_id=base.id,
            title=request.title,
            extra_metadata={
                "geo_patch": {
                    "base_artifact_id": str(base.id),
                    "op_counts": outcome.op_counts,
                    "added_indices": outcome.added_indices,
                    "modified_indices": outcome.modified_indices,
                    "deleted_base_indices": outcome.deleted_base_indices,
                    "note": request.note,
                }
            },
        )
        return GeoPatchReceipt(
            artifact_id=created.id,
            artifact_type=created.artifact_type,
            content_hash=created.sha256,
            derived_from_artifact_id=base.id,
            total_features=outcome.total_features,
            bounds=collection.bounds,
            added_indices=outcome.added_indices,
            modified_indices=outcome.modified_indices,
            deleted_base_indices=outcome.deleted_base_indices,
            op_counts=outcome.op_counts,
            created_at=created_at,
        )

    async def _artifact(
        self, access: WorkspaceAccess, artifact_id: UUID
    ) -> ArtifactObject:
        async with self._uow as uow:
            stored = await uow.artifacts.get(access.workspace_id, artifact_id)
        if stored is None:
            raise NotFoundError("Artifact", str(artifact_id))
        return stored


def _require_patchable(artifact: ArtifactObject) -> None:
    if (
        artifact.artifact_type != GEO_FEATURE_COLLECTION_ARTIFACT_TYPE
        or artifact.schema_version != 1
        or artifact.metadata.get("storage_format") != JSON_COLLECTIONS_STORAGE_FORMAT
    ):
        raise InvalidGeoPatchError(
            f"Artifact {artifact.id} is not a geo.feature_collection@1 artifact "
            "with chunked JSON storage"
        )


def _patched_collection(
    features: list[JsonObject],
    request: PatchGeoFeaturesRequest,
    source_name: str,
) -> tuple[GeoPatchOutcome, GeoFeatureCollection, JsonObject]:
    """Apply, validate and serialize the patch, all off the event loop."""
    outcome = apply_geo_patch(features, request.ops)
    try:
        collection = GeoFeatureCollection.from_features(outcome.features, source_name)
        payload = cast(JsonObject, collection.model_dump(mode="json"))
        # Encoding refuses text that is not valid Unicode, such as a lone surrogate.
        byte_size = len(collection.canonical_json_bytes())
    except (ValueError, ValidationError) as exc:
        raise InvalidGeoPatchError(f"The patched features are invalid: {exc}") from exc
    if byte_size > MAX_PATCHED_GEO_PAYLOAD_BYTES:
        raise GeoPatchLimitExceededError(
            f"The patched features take {byte_size} bytes; "
            f"the limit is {MAX_PATCHED_GEO_PAYLOAD_BYTES}"
        )
    return outcome, collection, payload


__all__ = ["MAX_PATCHED_GEO_PAYLOAD_BYTES", "ArtifactGeoPatchService"]
