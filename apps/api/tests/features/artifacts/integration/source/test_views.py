from __future__ import annotations

from grafy_api.features.artifacts.source.contracts import SourceRegionResponse
from grafy_core.domain.identity import (
    ActorContext,
    WorkspaceAccess,
    WorkspaceMembership,
    WorkspaceRole,
)
from PIL import Image

from apps.api.tests.features.artifacts.raster_support import (
    PAGE_CRS,
    USER,
    WS,
    grayscale,
    make,
    open_image,
    rgb,
)


async def test_source_views_describe_overview_and_region() -> None:
    viewer_access = WorkspaceAccess(
        actor=ActorContext(user_id=USER),
        workspace_id=WS,
        membership=WorkspaceMembership(
            workspace_id=WS, user_id=USER, role=WorkspaceRole.VIEWER
        ),
    )
    image = Image.new("RGB", (80, 40), (200, 20, 20))
    harness = await make(image, [grayscale()], max_level=0)
    described = await harness.views.info(viewer_access, harness.virtual.id, page=0)
    assert described.source_kind == "tiff"
    assert described.width == 80
    assert described.height == 40
    assert described.media_type == "image/tiff"

    overview = await harness.views.overview(
        viewer_access, harness.virtual.id, page=0, max_edge=128
    )
    assert overview.meta.source_kind == "tiff"
    assert overview.meta.source_width == 80
    picture = open_image(overview.png)
    assert rgb(picture, 1, 1)[0] == rgb(picture, 1, 1)[1] == rgb(picture, 1, 1)[2]

    region = await harness.views.region(
        viewer_access,
        harness.virtual.id,
        page=0,
        region=SourceRegionResponse(x=10, y=4, width=20, height=12),
        max_edge=1024,
    )
    assert region.meta.region.width == 20
    assert region.meta.region.height == 12
    assert region.meta.output_width == 20
    assert region.meta.output_height == 12
    assert region.meta.placement is not None
    assert region.meta.placement.crs == PAGE_CRS
    assert region.meta.placement.affine[2] == 2.0 * 10 + 1000.0
    crop = open_image(region.png)
    assert crop.size == (20, 12)
    assert rgb(crop, 1, 1)[0] == rgb(crop, 1, 1)[1]
