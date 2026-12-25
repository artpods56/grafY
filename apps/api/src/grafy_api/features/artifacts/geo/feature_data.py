"""Load stored feature collections as exact features or drawable GeoJSON."""

import asyncio
import json
from typing import cast

from grafy_core.artifacts import ArtifactObject, JsonObject
from grafy_core.artifacts.collections import (
    JSON_COLLECTIONS_STORAGE_FORMAT,
    load_json_collections_page,
)
from grafy_core.ports.storage import FileStoragePort
from grafy_core.spatial.contracts import (
    GeoFeatureCollection,
    GeoFeatureCollectionPayload,
)
from grafy_core.spatial.storage import load_feature_collection

from grafy_api.features.artifacts.errors import ArtifactResponseTooLargeError
from grafy_api.features.artifacts.geo.contracts import (
    GeoExactFeatureResponse,
    GeoFeatureManifestMetadata,
)
from grafy_api.features.artifacts.geo.sources import (
    GEOJSON_FILE_ARTIFACT_TYPE,
    GEO_FEATURE_COLLECTION_ARTIFACT_TYPE,
    feature_count,
)
from grafy_api.shared.failures import (
    ArtifactContentUnavailableError,
    WorkbenchOperationError,
)

# The browser parses and draws a feature collection whole, so the map only
# takes one it can hold comfortably. Larger collections need tiles.
GEO_FEATURE_DRAW_MAX_BYTES = 16 * 1_024 * 1_024


def _check_draw_size(artifact: ArtifactObject, byte_size: int | None) -> None:
    if byte_size is not None and byte_size > GEO_FEATURE_DRAW_MAX_BYTES:
        raise ArtifactResponseTooLargeError(
            artifact_id=artifact.id,
            byte_size=byte_size,
            max_byte_size=GEO_FEATURE_DRAW_MAX_BYTES,
        )


async def load_geojson_file_collection(
    artifact: ArtifactObject, storage: FileStoragePort
) -> GeoFeatureCollection:
    """Parse an uploaded file for a map without storing a converted artifact."""
    if (
        artifact.artifact_type != GEOJSON_FILE_ARTIFACT_TYPE
        or artifact.schema_version != 1
    ):
        raise WorkbenchOperationError(
            f"Artifact {artifact.id} is not a file.geojson@1 artifact"
        )
    if artifact.bucket is None or artifact.object_key is None:
        raise ArtifactContentUnavailableError(
            f"GeoJSON file artifact {artifact.id} has no storage object"
        )
    _check_draw_size(artifact, artifact.byte_size)
    try:
        raw_bytes = await storage.load_range(
            artifact.bucket, artifact.object_key, 0, GEO_FEATURE_DRAW_MAX_BYTES + 1
        )
    except Exception as exc:
        raise ArtifactContentUnavailableError(
            f"Could not load GeoJSON file artifact {artifact.id}"
        ) from exc
    _check_draw_size(artifact, len(raw_bytes))
    filename = artifact.metadata.get("original_filename")
    source_name = filename if isinstance(filename, str) and filename else "GeoJSON"
    # Malformed geometry types and oversized coordinate integers can fail
    # during the parser's set lookup or conversion to float.
    try:
        return await asyncio.to_thread(
            GeoFeatureCollection.from_geojson_bytes, raw_bytes, source_name
        )
    except (ValueError, TypeError, OverflowError) as exc:
        raise WorkbenchOperationError(
            f"Artifact {artifact.id} is not a valid WGS84 GeoJSON FeatureCollection"
        ) from exc


def _indexed_geojson(features: list[JsonObject]) -> bytes:
    indexed: list[JsonObject] = []
    for idx, feature in enumerate(features):
        raw_props = feature.get("properties")
        props = dict(cast(JsonObject, raw_props)) if isinstance(raw_props, dict) else {}
        props["__grafy_feature_index"] = idx
        indexed.append({**feature, "properties": props})
    return json.dumps(
        {"type": "FeatureCollection", "features": indexed},
        ensure_ascii=False,
        separators=(",", ":"),
    ).encode("utf-8")


class GeoFeatureReader:
    """Read stored feature artifacts without tile or raster responsibilities."""

    def __init__(self, storage: FileStoragePort) -> None:
        self._storage = storage

    async def load_exact_feature(
        self,
        artifact: ArtifactObject,
        feature_index: int,
    ) -> GeoExactFeatureResponse | None:
        if (
            artifact.artifact_type != GEO_FEATURE_COLLECTION_ARTIFACT_TYPE
            or artifact.schema_version != 1
            or artifact.metadata.get("storage_format")
            != JSON_COLLECTIONS_STORAGE_FORMAT
        ):
            raise WorkbenchOperationError(
                f"Artifact {artifact.id} is not a projected "
                "geo.feature_collection@1 artifact"
            )
        count = feature_count(artifact)
        if feature_index >= count:
            return None
        try:
            page = await load_json_collections_page(
                artifact,
                self._storage,
                offset=feature_index,
                limit=1,
            )
            if len(page.collections) != 1 or page.collections[0].id != "features":
                raise ValueError(
                    "Geo feature collection manifest must contain one "
                    "'features' collection"
                )
            features = page.collections[0].items
            if len(features) != 1 or features[0].get("type") != "Feature":
                raise ValueError(
                    f"Feature collection artifact {artifact.id} has invalid feature "
                    f"at index {feature_index}"
                )
            return GeoExactFeatureResponse(
                source_artifact_id=artifact.id,
                feature_index=feature_index,
                feature=features[0],
            )
        except ArtifactContentUnavailableError:
            raise
        except Exception as exc:
            raise ArtifactContentUnavailableError(
                f"Could not load feature {feature_index} from artifact {artifact.id}"
            ) from exc

    async def load_feature_geojson(
        self,
        artifact: ArtifactObject,
        *,
        include_indices: bool = False,
    ) -> bytes:
        """The stored features of one collection, as the GeoJSON a map draws."""
        if artifact.artifact_type == GEOJSON_FILE_ARTIFACT_TYPE:
            collection = await load_geojson_file_collection(artifact, self._storage)
            if include_indices:
                return await asyncio.to_thread(_indexed_geojson, collection.features)
            return await asyncio.to_thread(collection.canonical_json_bytes)
        if (
            artifact.artifact_type != GEO_FEATURE_COLLECTION_ARTIFACT_TYPE
            or artifact.schema_version != 1
            or artifact.metadata.get("storage_format")
            != JSON_COLLECTIONS_STORAGE_FORMAT
        ):
            raise WorkbenchOperationError(
                f"Artifact {artifact.id} is not a geo.feature_collection@1 artifact"
            )
        # The stored byte size is the canonical GeoJSON's, so an oversized
        # collection is refused before a chunk is read.
        _check_draw_size(artifact, artifact.byte_size)
        try:
            loaded = await load_feature_collection(
                artifact,
                self._storage,
                feature_count=feature_count(artifact),
                metadata_type=GeoFeatureManifestMetadata,
                payload_type=GeoFeatureCollectionPayload,
            )
        except ArtifactContentUnavailableError:
            raise
        except Exception as exc:
            raise ArtifactContentUnavailableError(
                f"Could not load the features of artifact {artifact.id}"
            ) from exc
        if include_indices:
            return await asyncio.to_thread(_indexed_geojson, loaded.payload.features)
        return loaded.content
