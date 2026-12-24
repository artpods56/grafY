"""Composite View rendering and pane metadata."""

from pathlib import Path

from grafy_api.features.renders import layout
from grafy_api.features.renders.draw import composition as draw_composition
from grafy_api.features.renders.models import RenderRect, ViewRenderMeta

from apps.api.tests.features.renders.integration.render_support import (
    decode,
    make_inspection,
    make_service,
    non_uniform,
    seed_geo,
    seed_table,
    view_of,
)
from apps.api.tests.features.renders.render_documents import (
    GRAPH_ID,
    OWNER_ACCESS,
    PROJECT_ID,
)


async def test_view_composite_layout_active_pane_and_metadata(tmp_path: Path) -> None:
    harness = make_service(tmp_path)
    await seed_table(harness.uow, harness.storage, rows=10)
    await seed_geo(harness.uow, harness.storage, count=3)
    view = view_of(harness.document, "view-main")
    inspection = make_inspection(view, active_pane_id="map-pane")
    width, height = 640, 480
    render = await harness.service.render_view(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=harness.document,
        view=view,
        width=width,
        height=height,
        inspection=inspection,
    )
    meta = render.meta
    assert isinstance(meta, ViewRenderMeta)
    assert meta.kind == "view"
    assert meta.view_id == "view-main"
    assert meta.view_title == "Places"
    assert meta.session_id == inspection.state.session_id
    assert meta.session_revision == inspection.state.revision
    assert meta.active_pane_id == "map-pane"
    area = RenderRect(
        x=0,
        y=draw_composition.VIEW_BAR_HEIGHT,
        width=width,
        height=height - draw_composition.VIEW_BAR_HEIGHT,
    )
    expected_rects = layout.layout_split_tree(view.root, area)
    assert {p.pane_id: p.rect for p in meta.panes} == expected_rects
    active = {p.pane_id for p in meta.panes if p.active}
    assert active == {"map-pane"}
    kinds = {p.pane_id: p.content_kind for p in meta.panes}
    assert kinds == {
        "table-pane": "table",
        "tool-pane": "live-tool",
        "map-pane": "map",
    }
    image = decode(render.png)
    assert image.size == (width, height)
    assert non_uniform(image)
