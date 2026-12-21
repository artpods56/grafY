from __future__ import annotations

import json
from pathlib import Path
from grafy_api.features.artifacts.content import ArtifactContentService
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_storage import LocalFileObjectStore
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


async def test_unregistered_inline_result_retains_json_preview(tmp_path: Path) -> None:
    artifact = ArtifactObject(
        workspace_id=WS,
        artifact_type="image.retired",
        schema_version=1,
        content_type="application/json",
        inline_payload={"window": {"width": 10}},
    )
    content = ArtifactContentService(
        InMemoryUnitOfWork(), LocalFileObjectStore(tmp_path)
    )

    body = await content.load_content(artifact)

    assert content_kind_of(artifact) == "json"
    assert json.loads(body) == artifact.inline_payload
