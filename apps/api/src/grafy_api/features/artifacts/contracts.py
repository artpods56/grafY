"""Authoring policy shared by artifact validation and the catalog."""

from typing import cast
from grafy_core.artifacts import ArtifactTypeKey, ArtifactTypeSpec, JsonObject
from grafy_core.spatial_contracts import GeoFeatureCollection
from grafy_core.table_contracts import TABLE_DATA

_FEATURE_COLLECTION = ArtifactTypeKey("geo.feature_collection", 1)


def is_artifact_authorable(spec: ArtifactTypeSpec) -> bool:
    if spec.key.id.startswith("file.") or spec.key.id == "image.raster":
        return False
    if spec.bundle.format == "inline-json":
        return True
    return (spec.key == TABLE_DATA.key and spec.bundle == TABLE_DATA.bundle) or (
        spec.key == _FEATURE_COLLECTION
        and spec.bundle.format == "object-set"
        and spec.bundle.version == 1
    )


def artifact_payload_schema(spec: ArtifactTypeSpec) -> JsonObject:
    # The portable object-set contract declares its storage shape separately.
    if spec.key == _FEATURE_COLLECTION and not spec.payload_schema:
        return cast(JsonObject, GeoFeatureCollection.model_json_schema())
    return spec.payload_schema
