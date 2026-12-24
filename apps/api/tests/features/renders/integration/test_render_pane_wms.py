"""Headless map panes render WMS layers as raster underlays."""

from pathlib import Path
from typing import cast
from uuid import UUID

import pytest
from grafy_api.features.renders.models import PaneRenderMeta
from grafy_api.features.view_sessions.contracts import (
    ViewSessionMapViewport,
    ViewSessionPanePatch,
)
from grafy_core.artifacts import ArtifactRef
from grafy_core.domain.graph_documents import (
    GraphDocument,
    GraphPoint,
    GraphPresentationDocument,
    GraphPresentationView,
    GraphPresentationViewPane,
    GraphPresentationViewPaneSourceCard,
    GraphPresentationViewSplitLeaf,
    GraphPresentationViewer,
)

from apps.api.tests.features.renders.integration.render_support import (
    FakeWmsPort,
    decode,
    make_inspection,
    make_service,
    non_uniform,
    pane_of,
    seed_feature_map_layer,
    seed_geo,
    seed_map_document,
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


def make_wms_document(map_id: UUID) -> GraphDocument:
    """One map pane whose card shows the seeded map document artifact."""
    pane = GraphPresentationViewPane(
        id="wms-pane",
        source=GraphPresentationViewPaneSourceCard(
            kind="card", card_id="artifact-viewer-wms"
        ),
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
            viewers=(
                GraphPresentationViewer(
                    id="artifact-viewer-wms",
                    position=GraphPoint(x=0.0, y=0.0),
                    layout=CARD_LAYOUT,
                    title="WMS map",
                    artifact_ref=ArtifactRef(
                        artifact_id=map_id,
                        artifact_type="geo.map_document",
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
