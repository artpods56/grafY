"""Headless map panes render WMS layers as raster underlays."""

from pathlib import Path
from typing import cast
from unittest.mock import Mock
from uuid import UUID

import pytest
from grafy_api.features.artifacts.content import ArtifactContentService
from grafy_api.features.artifacts.tables.service import ArtifactTableService
from grafy_api.features.renders.models import PaneRenderMeta, ViewRenderMeta
from grafy_api.features.renders.resolution.wms import UnderlayLimits, tile_bounds
from grafy_api.features.renders.service import HeadlessRenderService
from grafy_api.features.view_sessions.contracts import (
    ViewSessionMapViewport,
    ViewSessionPanePatch,
)
from grafy_core.artifacts import ArtifactRef
from grafy_core.domain.identity import (
    ActorContext,
    WorkspaceAccess,
    WorkspaceMembership,
    WorkspaceRole,
)
from grafy_core.domain.graph_documents import (
    GraphDocument,
    GraphPoint,
    GraphPresentationDocument,
    GraphPresentationView,
    GraphPresentationViewPane,
    GraphPresentationViewPaneSourceCard,
    GraphPresentationViewSplitBranch,
    GraphPresentationViewSplitLeaf,
    GraphPresentationCard,
)
from grafy_core.raster.windows import TiffPixelWindow
from PIL import Image

from apps.api.tests.features.artifacts.raster_support import (
    MASK_FILL,
    USER,
    WS,
    add_map_layer,
    make_masked,
)
from apps.api.tests.features.renders.integration.render_support import (
    FakeWmsPort,
    HangingWmsPort,
    SheetTiler,
    decode,
    make_inspection,
    make_service,
    non_uniform,
    pane_of,
    seed_feature_map_layer,
    seed_geo,
    seed_map_document,
    seed_mosaic_map_layer,
    seed_tiff,
    seed_wms_map_layer,
    view_of,
)
from apps.api.tests.features.renders.render_documents import (
    CARD_LAYOUT,
    GRAPH_ID,
    OWNER_ACCESS,
    PROJECT_ID,
)

_WMS_LAYER_ID = UUID("00000000-0000-4000-8000-0000000000e1")
_FEATURE_LAYER_ID = UUID("00000000-0000-4000-8000-0000000000e2")
_MAP_ID = UUID("00000000-0000-4000-8000-0000000000e3")
_WMS_RED = (200, 30, 30)
_MAP_BG = (234, 240, 246)
_ACCENT_BLUE = (37, 99, 235)
_WORLD_BOUNDS = (-180.0, -85.0, 180.0, 85.0)


def make_wms_document(
    map_id: UUID, artifact_type: str = "geo.map_document"
) -> GraphDocument:
    """One map pane whose card shows the seeded map artifact."""
    pane = GraphPresentationViewPane(
        id="wms-pane",
        source=GraphPresentationViewPaneSourceCard(kind="card", card_id="card-wms"),
    )
    view = GraphPresentationView(
        id="view-wms",
        title="WMS",
        root=GraphPresentationViewSplitLeaf(kind="leaf", pane_id="wms-pane"),
        panes=(pane,),
    )
    return GraphDocument(
        nodes=(),
        edges=(),
        presentation=GraphPresentationDocument(
            cards=(
                GraphPresentationCard(
                    id="card-wms",
                    position=GraphPoint(x=0.0, y=0.0),
                    layout=CARD_LAYOUT,
                    title="WMS map",
                    artifact_ref=ArtifactRef(
                        artifact_id=map_id,
                        artifact_type=artifact_type,
                        schema_version=1,
                    ),
                ),
            ),
            links=(),
            annotations=(),
            views=(view,),
        ),
    )


def color_count(png: bytes, color: tuple[int, int, int]) -> int:
    colors = decode(png).getcolors(maxcolors=1 << 24)
    if colors is None:
        return 0
    return next((count for count, seen in colors if seen == color), 0)


async def test_wms_layer_paints_a_raster_underlay_under_the_feature_layers(
    tmp_path: Path,
) -> None:
    # Prepare
    wms = FakeWmsPort()
    harness = make_service(tmp_path, wms=wms)
    collection = await seed_geo(harness.uow, harness.storage, count=3)
    feature_layer = await seed_feature_map_layer(
        harness.uow, layer_id=_FEATURE_LAYER_ID, source=collection
    )
    wms_layer = await seed_wms_map_layer(harness.uow, layer_id=_WMS_LAYER_ID)
    map_document = await seed_map_document(
        harness.uow, document_id=_MAP_ID, layers=[wms_layer, feature_layer]
    )
    document = make_wms_document(map_document.id)
    view = view_of(document, "view-wms")

    # Act
    render = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=document,
        view=view,
        pane=pane_of(view, "wms-pane"),
        width=640,
        height=480,
    )

    # Assert
    meta = cast(PaneRenderMeta, render.meta)
    assert meta.content_kind == "map"
    assert meta.summary == "3 features"
    assert not meta.truncated
    assert wms.requests
    for z, x, y in wms.requests:
        assert 0 <= z <= 22
        assert 0 <= x < (1 << z)
        assert 0 <= y < (1 << z)
    assert non_uniform(decode(render.png))
    assert color_count(render.png, _WMS_RED) > 1000


async def test_hidden_wms_layer_fetches_no_tiles_and_draws_no_underlay(
    tmp_path: Path,
) -> None:
    # Prepare
    wms = FakeWmsPort()
    harness = make_service(tmp_path, wms=wms)
    collection = await seed_geo(harness.uow, harness.storage, count=3)
    feature_layer = await seed_feature_map_layer(
        harness.uow, layer_id=_FEATURE_LAYER_ID, source=collection
    )
    wms_layer = await seed_wms_map_layer(
        harness.uow, layer_id=_WMS_LAYER_ID, visible=False
    )
    map_document = await seed_map_document(
        harness.uow, document_id=_MAP_ID, layers=[wms_layer, feature_layer]
    )
    document = make_wms_document(map_document.id)
    view = view_of(document, "view-wms")

    # Act
    render = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=document,
        view=view,
        pane=pane_of(view, "wms-pane"),
        width=640,
        height=480,
    )

    # Assert
    meta = cast(PaneRenderMeta, render.meta)
    assert meta.content_kind == "map"
    assert meta.summary == "3 features"
    assert wms.requests == []
    assert color_count(render.png, _WMS_RED) == 0
    assert non_uniform(decode(render.png))


async def test_failing_wms_upstream_degrades_without_crashing_the_feature_layers(
    tmp_path: Path,
) -> None:
    # Prepare
    wms = FakeWmsPort(error="upstream exploded")
    harness = make_service(tmp_path, wms=wms)
    collection = await seed_geo(harness.uow, harness.storage, count=3)
    feature_layer = await seed_feature_map_layer(
        harness.uow, layer_id=_FEATURE_LAYER_ID, source=collection
    )
    wms_layer = await seed_wms_map_layer(harness.uow, layer_id=_WMS_LAYER_ID)
    map_document = await seed_map_document(
        harness.uow, document_id=_MAP_ID, layers=[wms_layer, feature_layer]
    )
    document = make_wms_document(map_document.id)
    view = view_of(document, "view-wms")

    # Act
    render = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=document,
        view=view,
        pane=pane_of(view, "wms-pane"),
        width=640,
        height=480,
    )

    # Assert
    meta = cast(PaneRenderMeta, render.meta)
    assert meta.content_kind == "map"
    assert meta.summary == "3 features"
    assert meta.truncated
    assert wms.requests
    assert color_count(render.png, _WMS_RED) == 0
    assert non_uniform(decode(render.png))


async def test_empty_wms_tiles_degrade_without_crashing_the_feature_layers(
    tmp_path: Path,
) -> None:
    # Prepare
    wms = FakeWmsPort(empty=True)
    harness = make_service(tmp_path, wms=wms)
    collection = await seed_geo(harness.uow, harness.storage, count=3)
    feature_layer = await seed_feature_map_layer(
        harness.uow, layer_id=_FEATURE_LAYER_ID, source=collection
    )
    wms_layer = await seed_wms_map_layer(harness.uow, layer_id=_WMS_LAYER_ID)
    map_document = await seed_map_document(
        harness.uow, document_id=_MAP_ID, layers=[wms_layer, feature_layer]
    )
    document = make_wms_document(map_document.id)
    view = view_of(document, "view-wms")

    # Act
    render = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=document,
        view=view,
        pane=pane_of(view, "wms-pane"),
        width=640,
        height=480,
    )

    # Assert
    meta = cast(PaneRenderMeta, render.meta)
    assert meta.content_kind == "map"
    assert meta.summary == "3 features"
    assert meta.truncated
    assert wms.requests
    assert color_count(render.png, _WMS_RED) == 0
    assert non_uniform(decode(render.png))


async def test_wms_underlay_respects_the_layer_opacity(tmp_path: Path) -> None:
    # Prepare
    wms = FakeWmsPort()
    harness = make_service(tmp_path, wms=wms)
    collection = await seed_geo(harness.uow, harness.storage, count=3)
    feature_layer = await seed_feature_map_layer(
        harness.uow, layer_id=_FEATURE_LAYER_ID, source=collection
    )
    wms_layer = await seed_wms_map_layer(
        harness.uow, layer_id=_WMS_LAYER_ID, opacity=0.0
    )
    map_document = await seed_map_document(
        harness.uow, document_id=_MAP_ID, layers=[wms_layer, feature_layer]
    )
    document = make_wms_document(map_document.id)
    view = view_of(document, "view-wms")

    # Act
    render = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=document,
        view=view,
        pane=pane_of(view, "wms-pane"),
        width=640,
        height=480,
    )

    # Assert
    meta = cast(PaneRenderMeta, render.meta)
    assert meta.summary == "3 features"
    assert wms.requests
    assert color_count(render.png, _WMS_RED) == 0


@pytest.mark.parametrize(
    ("viewport_zoom", "min_zoom", "max_zoom", "expected_zoom"),
    [
        (10.0, 0, 22, 10),
        (20.0, 0, 6, 6),
        (2.0, 5, 22, 5),
    ],
)
async def test_wms_fetch_uses_the_viewport_zoom_clamped_to_the_layer_range(
    tmp_path: Path,
    viewport_zoom: float,
    min_zoom: int,
    max_zoom: int,
    expected_zoom: int,
) -> None:
    # Prepare
    wms = FakeWmsPort()
    harness = make_service(tmp_path, wms=wms)
    wms_layer = await seed_wms_map_layer(
        harness.uow,
        layer_id=_WMS_LAYER_ID,
        min_zoom=min_zoom,
        max_zoom=max_zoom,
    )
    map_document = await seed_map_document(
        harness.uow, document_id=_MAP_ID, layers=[wms_layer]
    )
    document = make_wms_document(map_document.id)
    view = view_of(document, "view-wms")
    inspection = make_inspection(
        view,
        patches=(
            ViewSessionPanePatch(
                pane_id="wms-pane",
                viewport=ViewSessionMapViewport(
                    kind="map",
                    center=(2.1, 48.1),
                    zoom=viewport_zoom,
                    bearing=0.0,
                ),
            ),
        ),
    )

    # Act
    render = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=document,
        view=view,
        pane=pane_of(view, "wms-pane"),
        width=640,
        height=480,
        inspection=inspection,
    )

    # Assert
    meta = cast(PaneRenderMeta, render.meta)
    assert meta.content_kind == "map"
    assert wms.requests
    assert {z for z, _, _ in wms.requests} == {expected_zoom}


async def test_hanging_wms_keeps_finished_tiles_and_still_draws_the_features(
    tmp_path: Path,
) -> None:
    # Prepare
    wms = HangingWmsPort(answered=1)
    harness = make_service(
        tmp_path, wms=wms, underlay_limits=UnderlayLimits(timeout_seconds=0.5)
    )
    collection = await seed_geo(harness.uow, harness.storage, count=3)
    feature_layer = await seed_feature_map_layer(
        harness.uow, layer_id=_FEATURE_LAYER_ID, source=collection
    )
    wms_layer = await seed_wms_map_layer(harness.uow, layer_id=_WMS_LAYER_ID)
    map_document = await seed_map_document(
        harness.uow,
        document_id=_MAP_ID,
        layers=[wms_layer, feature_layer],
    )
    document = make_wms_document(map_document.id)
    view = view_of(document, "view-wms")

    # Act
    render = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=document,
        view=view,
        pane=pane_of(view, "wms-pane"),
        width=640,
        height=480,
    )

    # Assert
    meta = cast(PaneRenderMeta, render.meta)
    assert meta.summary == "3 features"
    assert meta.truncated
    assert wms.hanging > 0
    assert wms.cancelled == wms.hanging
    assert color_count(render.png, _WMS_RED) > 1000
    assert color_count(render.png, _ACCENT_BLUE) > 0


async def test_a_hanging_wms_layer_does_not_starve_a_healthy_one(
    tmp_path: Path,
) -> None:
    # Prepare
    wms = HangingWmsPort(hanging_layer="slow")
    harness = make_service(
        tmp_path, wms=wms, underlay_limits=UnderlayLimits(timeout_seconds=0.5)
    )
    slow = await seed_wms_map_layer(
        harness.uow, layer_id=_WMS_LAYER_ID, service_layer="slow"
    )
    healthy = await seed_wms_map_layer(harness.uow, layer_id=_FEATURE_LAYER_ID)
    map_document = await seed_map_document(
        harness.uow, document_id=_MAP_ID, layers=[slow, healthy]
    )
    document = make_wms_document(map_document.id)
    view = view_of(document, "view-wms")

    # Act
    render = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=document,
        view=view,
        pane=pane_of(view, "wms-pane"),
        width=640,
        height=480,
    )

    # Assert
    picture = decode(render.png)
    assert cast(PaneRenderMeta, render.meta).truncated
    for point in ((320, 240), (220, 140), (420, 340)):
        assert picture.getpixel(point) == _WMS_RED


async def test_map_panes_of_one_view_share_an_underlay_deadline(
    tmp_path: Path,
) -> None:
    # Prepare
    wms = HangingWmsPort()
    harness = make_service(
        tmp_path,
        wms=wms,
        underlay_limits=UnderlayLimits(timeout_seconds=60.0, view_timeout_seconds=0.1),
    )
    wms_layer = await seed_wms_map_layer(harness.uow, layer_id=_WMS_LAYER_ID)
    map_document = await seed_map_document(
        harness.uow, document_id=_MAP_ID, layers=[wms_layer]
    )
    document = make_wms_document(map_document.id)
    single = view_of(document, "view-wms")
    second_pane = single.panes[0].model_copy(update={"id": "second-pane"})
    view = GraphPresentationView(
        id="view-two-maps",
        title="Two maps",
        root=GraphPresentationViewSplitBranch(
            kind="split",
            id="split",
            axis="row",
            ratio=0.5,
            first=GraphPresentationViewSplitLeaf(kind="leaf", pane_id="wms-pane"),
            second=GraphPresentationViewSplitLeaf(kind="leaf", pane_id="second-pane"),
        ),
        panes=(single.panes[0], second_pane),
    )

    # Act
    render = await harness.service.render_view(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=document,
        view=view,
        width=640,
        height=480,
    )

    # Assert
    meta = cast(ViewRenderMeta, render.meta)
    assert [pane.content_kind for pane in meta.panes] == ["map", "map"]
    assert meta.truncated


async def test_zoomed_viewport_over_a_world_wms_fetches_only_its_own_tiles(
    tmp_path: Path,
) -> None:
    # Prepare
    wms = FakeWmsPort()
    harness = make_service(tmp_path, wms=wms)
    wms_layer = await seed_wms_map_layer(
        harness.uow, layer_id=_WMS_LAYER_ID, bounds=_WORLD_BOUNDS
    )
    map_document = await seed_map_document(
        harness.uow, document_id=_MAP_ID, layers=[wms_layer]
    )
    document = make_wms_document(map_document.id)
    view = view_of(document, "view-wms")
    inspection = make_inspection(
        view,
        patches=(
            ViewSessionPanePatch(
                pane_id="wms-pane",
                viewport=ViewSessionMapViewport(
                    kind="map", center=(21.0, 52.2), zoom=15.0, bearing=0.0
                ),
            ),
        ),
    )

    # Act
    render = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=document,
        view=view,
        pane=pane_of(view, "wms-pane"),
        width=640,
        height=480,
        inspection=inspection,
    )

    # Assert
    assert not cast(PaneRenderMeta, render.meta).truncated
    assert {z for z, _, _ in wms.requests} == {15}
    assert len(wms.requests) <= 12
    for z, x, y in wms.requests:
        west, south, east, north = tile_bounds(z, x, y)
        assert west < 21.02 and east > 20.98
        assert south < 52.22 and north > 52.18
    assert color_count(render.png, _WMS_RED) > 640 * 400


async def test_world_wms_does_not_shrink_the_features_to_a_dot(tmp_path: Path) -> None:
    # Prepare
    wms = FakeWmsPort(color=(120, 180, 120))
    harness = make_service(tmp_path, wms=wms)
    collection = await seed_geo(harness.uow, harness.storage, count=3)
    feature_layer = await seed_feature_map_layer(
        harness.uow, layer_id=_FEATURE_LAYER_ID, source=collection
    )
    wms_layer = await seed_wms_map_layer(
        harness.uow, layer_id=_WMS_LAYER_ID, bounds=_WORLD_BOUNDS
    )
    map_document = await seed_map_document(
        harness.uow,
        document_id=_MAP_ID,
        layers=[wms_layer, feature_layer],
    )
    document = make_wms_document(map_document.id)
    view = view_of(document, "view-wms")

    # Act
    render = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=document,
        view=view,
        pane=pane_of(view, "wms-pane"),
        width=640,
        height=480,
    )

    # Assert
    picture = decode(render.png)
    blue = [
        (x, y)
        for x in range(640)
        for y in range(40, 450)
        if picture.getpixel((x, y)) == _ACCENT_BLUE
    ]
    assert max(y for _, y in blue) - min(y for _, y in blue) > 300
    assert min(z for z, _, _ in wms.requests) >= 10
    assert not cast(PaneRenderMeta, render.meta).truncated


async def test_the_map_document_initial_bounds_frame_the_map(tmp_path: Path) -> None:
    # Prepare
    wms = FakeWmsPort()
    harness = make_service(tmp_path, wms=wms)
    collection = await seed_geo(harness.uow, harness.storage, count=3)
    feature_layer = await seed_feature_map_layer(
        harness.uow, layer_id=_FEATURE_LAYER_ID, source=collection
    )
    wms_layer = await seed_wms_map_layer(
        harness.uow, layer_id=_WMS_LAYER_ID, bounds=_WORLD_BOUNDS
    )
    map_document = await seed_map_document(
        harness.uow,
        document_id=_MAP_ID,
        layers=[wms_layer, feature_layer],
        initial_bounds=(-10.0, 35.0, 30.0, 60.0),
    )
    document = make_wms_document(map_document.id)
    view = view_of(document, "view-wms")

    # Act
    render = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=document,
        view=view,
        pane=pane_of(view, "wms-pane"),
        width=640,
        height=480,
    )

    # Assert
    assert not cast(PaneRenderMeta, render.meta).truncated
    assert {z for z, _, _ in wms.requests} <= {3, 4}


async def test_a_wms_layer_over_the_tile_budget_marks_the_picture_truncated(
    tmp_path: Path,
) -> None:
    # Prepare
    wms = FakeWmsPort()
    harness = make_service(tmp_path, wms=wms)
    collection = await seed_geo(harness.uow, harness.storage, count=3)
    feature_layer = await seed_feature_map_layer(
        harness.uow, layer_id=_FEATURE_LAYER_ID, source=collection
    )
    wms_layer = await seed_wms_map_layer(
        harness.uow, layer_id=_WMS_LAYER_ID, bounds=_WORLD_BOUNDS, min_zoom=18
    )
    map_document = await seed_map_document(
        harness.uow,
        document_id=_MAP_ID,
        layers=[wms_layer, feature_layer],
    )
    document = make_wms_document(map_document.id)
    view = view_of(document, "view-wms")

    # Act
    render = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=document,
        view=view,
        pane=pane_of(view, "wms-pane"),
        width=640,
        height=480,
    )

    # Assert
    meta = cast(PaneRenderMeta, render.meta)
    assert meta.summary == "3 features"
    assert meta.truncated
    assert wms.requests == []


async def test_a_raster_mosaic_layer_is_drawn_from_its_tiles(tmp_path: Path) -> None:
    # Prepare
    green = (30, 160, 60)
    tiler = SheetTiler(
        {
            "west.tif": ((2.0, 48.0, 2.1, 48.2), _WMS_RED),
            "east.tif": ((2.3, 48.0, 2.4, 48.2), green),
        }
    )
    harness = make_service(tmp_path, tiler=tiler)
    west = await seed_tiff(harness.uow, artifact_id=UUID(int=101), key="west.tif")
    east = await seed_tiff(harness.uow, artifact_id=UUID(int=102), key="east.tif")
    mosaic = await seed_mosaic_map_layer(
        harness.uow, layer_id=_WMS_LAYER_ID, sources=[west, east]
    )
    document = make_wms_document(mosaic.id, "geo.map_layer")
    view = view_of(document, "view-wms")

    # Act
    render = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=document,
        view=view,
        pane=pane_of(view, "wms-pane"),
        width=640,
        height=480,
    )

    # Assert
    assert not cast(PaneRenderMeta, render.meta).truncated
    assert {key for key, _, _, _ in tiler.geo_tiles} == {"west.tif", "east.tif"}
    assert color_count(render.png, _WMS_RED) > 1000
    assert color_count(render.png, green) > 1000


async def test_a_masked_later_page_is_drawn_from_its_own_tiles() -> None:
    # Prepare
    harness = await make_masked(
        Image.new("RGB", (512, 512), _WMS_RED),
        window=TiffPixelWindow(page=1, col=0, row=0, width=512, height=512),
    )
    assert harness.geo is not None and harness.tiles is not None
    service = HeadlessRenderService(
        content=ArtifactContentService(harness.uow, harness.storage),
        tables=ArtifactTableService(harness.uow, harness.storage),
        geo=harness.geo,
        geo_tiles=harness.tiles,
        source_views=harness.views,
        thumbnails=harness.thumbnails,
        artifact_regions=Mock(),
    )
    access = WorkspaceAccess(
        actor=ActorContext(user_id=USER),
        workspace_id=WS,
        membership=WorkspaceMembership(
            workspace_id=WS, user_id=USER, role=WorkspaceRole.VIEWER
        ),
    )
    layer = await add_map_layer(harness)
    document = make_wms_document(layer.id, "geo.map_layer")
    view = view_of(document, "view-wms")

    # Act
    render = await service.render_pane(
        access=access,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=document,
        view=view,
        pane=pane_of(view, "wms-pane"),
        width=640,
        height=480,
    )

    # Assert
    picture = decode(render.png)
    assert not cast(PaneRenderMeta, render.meta).truncated
    assert set(harness.tiler.geo_tile_pages) == {1}
    assert harness.tiler.thumbnails == []
    assert picture.getpixel((320, 244)) == _WMS_RED
    assert picture.getpixel((10, 244)) == _MAP_BG
    assert color_count(render.png, MASK_FILL) == 0


async def test_a_sheet_whose_overview_fails_marks_the_picture_truncated(
    tmp_path: Path,
) -> None:
    # Prepare
    tiler = SheetTiler({"sheet.tif": ((2.0, 48.0, 2.2, 48.2), _WMS_RED)})
    harness = make_service(tmp_path, tiler=tiler)
    collection = await seed_geo(harness.uow, harness.storage, count=3)
    sheet = await seed_tiff(harness.uow, artifact_id=UUID(int=101), key="sheet.tif")
    map_document = await seed_map_document(
        harness.uow, document_id=_MAP_ID, layers=[sheet, collection]
    )
    document = make_wms_document(map_document.id)
    view = view_of(document, "view-wms")

    # Act
    render = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=document,
        view=view,
        pane=pane_of(view, "wms-pane"),
        width=640,
        height=480,
    )

    # Assert
    meta = cast(PaneRenderMeta, render.meta)
    assert meta.summary == "3 features"
    assert meta.truncated
