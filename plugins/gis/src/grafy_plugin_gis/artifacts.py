from typing import cast

from grafy_core.artifacts import (
    ArtifactPreviewKind,
    ArtifactTypeKey,
    ArtifactTypeSpec,
    JsonObject,
)
from grafy_core.spatial_artifacts import (
    GEO_FEATURE_COLLECTION as GEO_FEATURE_COLLECTION,
)

from grafy_core.spatial_contracts import (
    GeoMapDocument,
    GeoMapLayer,
)

from grafy_plugin_gis.place_contracts import GeoPlaceCandidates, GeoPoint


GEO_MAP_LAYER = ArtifactTypeSpec(
    key=ArtifactTypeKey("geo.map_layer", 1),
    title="Map layer",
    payload_schema=cast(JsonObject, GeoMapLayer.model_json_schema()),
    preview_kind=ArtifactPreviewKind.MAP,
)

GEO_MAP_DOCUMENT = ArtifactTypeSpec(
    key=ArtifactTypeKey("geo.map_document", 1),
    title="Map document",
    payload_schema=cast(JsonObject, GeoMapDocument.model_json_schema()),
    preview_kind=ArtifactPreviewKind.MAP,
)

GEO_POINT = ArtifactTypeSpec(
    key=ArtifactTypeKey("geo.point", 1),
    title="Map point",
    payload_schema=cast(JsonObject, GeoPoint.model_json_schema()),
    preview_kind=ArtifactPreviewKind.TEXT,
)

GEO_PLACE_CANDIDATES = ArtifactTypeSpec(
    key=ArtifactTypeKey("geo.place_candidates", 1),
    title="Place candidates",
    payload_schema=cast(JsonObject, GeoPlaceCandidates.model_json_schema()),
    preview_kind=ArtifactPreviewKind.TEXT,
)
