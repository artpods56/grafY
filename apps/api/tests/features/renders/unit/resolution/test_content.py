from __future__ import annotations

from grafy_api.features.renders.resolution.content import content_kind_of
from grafy_core.artifacts import ArtifactObject

from apps.api.tests.features.artifacts.raster_support import WS


def test_content_kind_of_a_virtual_raster_is_tiff() -> None:
    artifact = ArtifactObject(
        workspace_id=WS,
        artifact_type="image.virtual_raster",
        schema_version=1,
        content_type="application/json",
    )
    assert content_kind_of(artifact) == "tiff"
    assert content_kind_of(None) == "missing"
