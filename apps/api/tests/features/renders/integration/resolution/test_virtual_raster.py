from __future__ import annotations

from unittest.mock import Mock

from grafy_api.features.artifacts.content import ArtifactContentService
from grafy_api.features.artifacts.tables.service import ArtifactTableService
from grafy_api.features.renders.draw.panes import ImagePaneSpec
from grafy_api.features.renders.resolution.content import (
    ContentResolution,
    content_kind_of,
)
from grafy_core.domain.identity import (
    ActorContext,
    WorkspaceAccess,
    WorkspaceMembership,
    WorkspaceRole,
)
from PIL import Image

from apps.api.tests.features.artifacts.raster_support import (
    USER,
    WS,
    make,
    open_image,
    store_window,
)


async def test_window_pane_keeps_native_page_dimensions_for_a_cropped_picture() -> None:
    harness = await make(Image.new("RGB", (2048, 1024), "blue"), [], max_level=11)
    artifact = await store_window(harness)
    access = WorkspaceAccess(
        actor=ActorContext(user_id=USER),
        workspace_id=WS,
        membership=WorkspaceMembership(
            workspace_id=WS, user_id=USER, role=WorkspaceRole.VIEWER
        ),
    )
    content = ContentResolution(
        content=ArtifactContentService(harness.uow, harness.storage),
        tables=ArtifactTableService(harness.uow, harness.storage),
        source_views=harness.views,
        thumbnails=harness.thumbnails,
        artifact_regions=Mock(),
    )

    pane, truncated, summary = await content.image_body(
        access, artifact, viewport=None, selection=None
    )
    card = await content.thumbnail(WS, artifact)

    assert content_kind_of(artifact) == "tiff"
    assert isinstance(pane, ImagePaneSpec) and pane.png is not None
    assert not truncated and "256,128" in summary
    assert (pane.source_width, pane.source_height) == (2048, 1024)
    assert open_image(pane.png).size == (128, 128)
    assert card is not None and open_image(card).size == (128, 128)
