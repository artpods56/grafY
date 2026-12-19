"""Load stored feature collections as exact features or drawable GeoJSON."""

import json
from typing import cast

from grafy_core.artifacts import ArtifactObject
from grafy_core.artifacts.collections import (
    JSON_COLLECTIONS_STORAGE_FORMAT,
    load_json_collections_page,
)
from grafy_core.ports.storage import FileStoragePort
from grafy_core.spatial.storage import load_feature_collection
from grafy_core.spatial_contracts import GeoFeatureCollectionPayload

from grafy_api.features.artifacts.errors import ArtifactResponseTooLargeError
from grafy_api.features.artifacts.geo.contracts import (
    GeoExactFeatureResponse,
    GeoFeatureManifestMetadata,
)
from grafy_api.features.artifacts.geo.sources import (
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
        if (
            artifact.byte_size is not None
            and artifact.byte_size > GEO_FEATURE_DRAW_MAX_BYTES
        ):
            raise ArtifactResponseTooLargeError(
                artifact_id=artifact.id,
                byte_size=artifact.byte_size,
                max_byte_size=GEO_FEATURE_DRAW_MAX_BYTES,
            )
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
        if not include_indices:
            return loaded.content
        features: list[dict[str, object]] = []
        for idx, feature in enumerate(loaded.payload.features):
            raw_props = feature.get("properties")
            props: dict[str, object] = (
                dict(cast(dict[str, object], raw_props))
                if isinstance(raw_props, dict)
                else {}
            )
            props["__grafy_feature_index"] = idx
            features.append({**feature, "properties": props})
        return json.dumps(
            {"type": "FeatureCollection", "features": features},
            ensure_ascii=False,
            separators=(",", ":"),
        ).encode("utf-8")
