"""Pane rendering with artifacts, live tools and run outputs."""

from pathlib import Path
from typing import cast

from grafy_api.features.artifacts.contracts import ArtifactValueFilter
from grafy_core.domain.graph_documents import (
    GraphPresentationViewPane,
    GraphPresentationViewPaneSourceDecisionQueue,
)
from grafy_api.features.renders.models import (
    MAX_GEO_FEATURES_DRAWN,
    MAX_TABLE_ROWS_DRAWN,
    PaneRenderMeta,
    ViewRenderMeta,
)
from grafy_api.features.view_sessions.contracts import (
    ViewSessionCandidate,
    ViewSessionImageViewport,
    ViewSessionItem,
    ViewSessionMapViewport,
    ViewSessionPanePatch,
    ViewSessionResult,
    ViewSessionSelection,
)

from apps.api.tests.features.renders.integration.render_support import (
    FakeRuns,
    decode,
    make_inspection,
    make_service,
    non_uniform,
    pane_of,
    seed_geo,
    seed_image,
    seed_table,
    seed_text,
    table_result,
    view_of,
)
from apps.api.tests.features.renders.render_documents import (
    GEO_ID,
    IMAGE_ID,
    OWNER_ACCESS,
    PROJECT_ID,
    TABLE_ID,
)


async def test_table_pane_render_with_filters_and_selection(tmp_path: Path) -> None:
    harness = make_service(tmp_path)
    await seed_table(harness.uow, harness.storage, rows=50)
    view = view_of(harness.document, "view-main")
    pane = pane_of(view, "table-pane")
    inspection = make_inspection(
        view,
        active_pane_id="table-pane",
        patches=(
            ViewSessionPanePatch(
                pane_id="table-pane",
                selection=ViewSessionSelection(
                    artifact_id=TABLE_ID,
                    items=(
                        ViewSessionItem(kind="row", index=1),
                        ViewSessionItem(kind="row", index=3),
                    ),
                ),
                filters=(
                    ArtifactValueFilter(column="name", op="contains", value="city"),
                ),
            ),
        ),
    )
    render = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        document=harness.document,
        view=view,
        pane=pane,
        width=640,
        height=480,
        inspection=inspection,
    )
    meta = render.meta
    assert isinstance(meta, PaneRenderMeta)
    assert meta.kind == "pane"
    assert meta.pane_id == "table-pane"
    assert meta.source_kind == "card"
    assert meta.content_kind == "table"
    assert meta.session_id == inspection.state.session_id
    assert meta.session_revision == inspection.state.revision
    assert meta.selected_count == 2
    assert meta.filter_count == 1
    assert meta.truncated is True  # 50 rows, only 40 drawn
    image = decode(render.png)
    assert image.size == (640, 480)
    assert non_uniform(image)
    # The selection really narrowed the page: the focus row anchors the window.
    assert meta.summary == "50 rows"


async def test_table_pane_feature_cap_is_max_rows_drawn(tmp_path: Path) -> None:
    harness = make_service(tmp_path)
    await seed_table(harness.uow, harness.storage, rows=MAX_TABLE_ROWS_DRAWN)
    view = view_of(harness.document, "view-main")
    pane = pane_of(view, "table-pane")
    render = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        document=harness.document,
        view=view,
        pane=pane,
        width=320,
        height=256,
    )
    assert cast(PaneRenderMeta, render.meta).truncated is False


async def test_geo_pane_render_with_viewport_selection_and_candidate_pins(
    tmp_path: Path,
) -> None:
    harness = make_service(tmp_path)
    await seed_geo(harness.uow, harness.storage, count=4)
    view = view_of(harness.document, "view-main")
    map_pane = pane_of(view, "map-pane")
    inspection = make_inspection(
        view,
        patches=(
            # Selection/filters first: a later patch of another pane's selection
            # would clear candidates, so candidates go last.
            ViewSessionPanePatch(
                pane_id="map-pane",
                selection=ViewSessionSelection(
                    artifact_id=GEO_ID,
                    items=(ViewSessionItem(kind="feature", index=2),),
                ),
                viewport=ViewSessionMapViewport(
                    kind="map", center=(2.15, 48.15), zoom=12.0, bearing=0.0
                ),
            ),
            ViewSessionPanePatch(
                pane_id="tool-pane",
                candidates=ViewSessionResult(
                    status="ready",
                    rows=(
                        ViewSessionCandidate(
                            id="c1", label="Paris", lon=2.35, lat=48.85, score=0.9
                        ),
                        ViewSessionCandidate(
                            id="c2", label="Lyon", lon=4.8, lat=45.7, score=0.4
                        ),
                    ),
                ),
            ),
        ),
    )
    render = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        document=harness.document,
        view=view,
        pane=map_pane,
        width=640,
        height=480,
        inspection=inspection,
    )
    meta = cast(PaneRenderMeta, render.meta)
    assert meta.content_kind == "map"
    assert meta.selected_count == 1
    assert meta.summary == "4 features"
    assert meta.truncated is False
    image = decode(render.png)
    assert image.size == (640, 480)
    assert non_uniform(image)
    # The sibling live-tool pane's candidates reached the map as pins: the map
    # pane itself holds no candidates of its own.
    tool_session = next(p for p in inspection.state.panes if p.pane_id == "tool-pane")
    assert tool_session.candidates is not None
    assert len(tool_session.candidates.rows) == 2


async def test_geo_pane_feature_cap_truncates(tmp_path: Path) -> None:
    harness = make_service(tmp_path)
    await seed_geo(harness.uow, harness.storage, count=MAX_GEO_FEATURES_DRAWN + 1)
    view = view_of(harness.document, "view-main")
    render = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        document=harness.document,
        view=view,
        pane=pane_of(view, "map-pane"),
        width=320,
        height=256,
    )
    meta = cast(PaneRenderMeta, render.meta)
    assert meta.truncated is True
    assert meta.summary == f"{MAX_GEO_FEATURES_DRAWN + 1} features"
    assert non_uniform(decode(render.png))


async def test_image_pane_render_full_and_viewport_crop(tmp_path: Path) -> None:
    harness = make_service(tmp_path)
    await seed_image(harness.uow, harness.storage, width=400, height=200)
    view = view_of(harness.document, "view-img")
    pane = pane_of(view, "img-pane")

    full = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        document=harness.document,
        view=view,
        pane=pane,
        width=320,
        height=256,
    )
    meta = cast(PaneRenderMeta, full.meta)
    assert meta.content_kind == "image"
    assert meta.summary == "overview"
    assert non_uniform(decode(full.png))

    inspection = make_inspection(
        view,
        patches=(
            ViewSessionPanePatch(
                pane_id="img-pane",
                viewport=ViewSessionImageViewport(
                    kind="image", page=0, x=0.25, y=0.25, width=0.5, height=0.5
                ),
                selection=ViewSessionSelection(
                    artifact_id=IMAGE_ID,
                    items=(ViewSessionItem(kind="region", index=0, label="region A"),),
                ),
            ),
        ),
    )
    cropped = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        document=harness.document,
        view=view,
        pane=pane,
        width=320,
        height=256,
        inspection=inspection,
    )
    meta = cast(PaneRenderMeta, cropped.meta)
    assert meta.selected_count == 1
    assert "region" in meta.summary
    image = decode(cropped.png)
    assert non_uniform(image)


async def test_image_pane_oversized_region_falls_back_to_overview(
    tmp_path: Path,
) -> None:
    harness = make_service(tmp_path)
    await seed_image(harness.uow, harness.storage, width=2000, height=1000)
    view = view_of(harness.document, "view-img")
    inspection = make_inspection(
        view,
        patches=(
            ViewSessionPanePatch(
                pane_id="img-pane",
                viewport=ViewSessionImageViewport(
                    kind="image", page=0, x=0.0, y=0.0, width=0.9, height=0.9
                ),
            ),
        ),
    )
    render = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        document=harness.document,
        view=view,
        pane=pane_of(view, "img-pane"),
        width=320,
        height=256,
        inspection=inspection,
    )
    meta = cast(PaneRenderMeta, render.meta)
    # 1800x900 source pixels exceed the region cap: the bounded overview is shown.
    assert meta.summary == "region too large; overview shown"
    assert non_uniform(decode(render.png))


async def test_live_tool_pane_shows_candidates_and_never_invokes(
    tmp_path: Path,
) -> None:
    harness = make_service(tmp_path)
    view = view_of(harness.document, "view-main")
    pane = pane_of(view, "tool-pane")
    inspection = make_inspection(
        view,
        patches=(
            ViewSessionPanePatch(
                pane_id="tool-pane",
                candidates=ViewSessionResult(
                    status="pending",
                    rows=(
                        ViewSessionCandidate(
                            id="c1", label="Alpha", lon=None, lat=None
                        ),
                        ViewSessionCandidate(id="c2", label="Beta", lon=1.0, lat=2.0),
                    ),
                ),
            ),
        ),
    )
    render = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        document=harness.document,
        view=view,
        pane=pane,
        width=320,
        height=256,
        inspection=inspection,
    )
    meta = cast(PaneRenderMeta, render.meta)
    assert meta.content_kind == "live-tool"
    assert meta.source_kind == "live-tool"
    assert meta.candidate_count == 2
    assert meta.summary == "2 candidates"
    image = decode(render.png)
    assert non_uniform(image)

    idle = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        document=harness.document,
        view=view,
        pane=pane,
        width=320,
        height=256,
    )
    assert cast(PaneRenderMeta, idle.meta).summary == "idle"


async def test_output_pane_resolves_latest_instance_result(tmp_path: Path) -> None:
    harness = make_service(tmp_path)
    await seed_table(harness.uow, harness.storage, rows=5)
    view = view_of(harness.document, "view-out")
    render = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        document=harness.document,
        view=view,
        pane=pane_of(view, "out-pane"),
        width=320,
        height=256,
        instance_results=FakeRuns({"a": table_result()}),
    )
    meta = cast(PaneRenderMeta, render.meta)
    assert meta.source_kind == "output"
    assert meta.content_kind == "table"
    assert non_uniform(decode(render.png))

    # Without any run result the pane falls back to a clean "No output yet" card.
    empty = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        document=harness.document,
        view=view,
        pane=pane_of(view, "out-pane"),
        width=320,
        height=256,
        instance_results=FakeRuns({}),
    )
    empty_meta = cast(PaneRenderMeta, empty.meta)
    assert empty_meta.content_kind == "missing"
    assert non_uniform(decode(empty.png))


async def test_fallback_panes_never_crash(tmp_path: Path) -> None:
    harness = make_service(tmp_path)
    await seed_text(harness.uow)
    view = view_of(harness.document, "view-flow")
    render = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        document=harness.document,
        view=view,
        pane=pane_of(view, "flow-pane"),
        width=320,
        height=256,
    )
    meta = cast(PaneRenderMeta, render.meta)
    assert meta.source_kind == "flow"
    assert meta.content_kind == "flow"
    assert non_uniform(decode(render.png))


async def test_saved_filters_intersect_session_before_pagination(
    tmp_path: Path,
) -> None:
    harness = make_service(tmp_path)
    await seed_table(harness.uow, harness.storage, rows=100)
    view = view_of(harness.document, "view-main")
    pane = pane_of(view, "table-pane").model_copy(
        update={
            "filters": (ArtifactValueFilter(column="pop", op="gte", value=1090),),
            "visible_columns": ("name",),
        }
    )
    view = view.model_copy(update={"panes": (pane, *view.panes[1:])})
    inspection = make_inspection(
        view,
        patches=(
            ViewSessionPanePatch(
                pane_id=pane.id,
                filters=(ArtifactValueFilter(column="pop", op="lt", value=1094),),
            ),
        ),
    )

    render = await harness.service.render_view(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        document=harness.document,
        view=view,
        width=960,
        height=640,
        inspection=inspection,
    )

    assert isinstance(render.meta, ViewRenderMeta)
    table = next(p for p in render.meta.panes if p.pane_id == pane.id)
    assert table.summary == "4 rows"
    assert table.filter_count == 2


async def test_filtered_decision_queue_renders_its_wired_table(tmp_path: Path) -> None:
    harness = make_service(tmp_path)
    await seed_table(harness.uow, harness.storage, rows=100)
    document = harness.document
    first, second = document.nodes[:2]
    node = second.model_copy(
        update={
            "operator_id": "table.apply_decisions",
            "config": {"key_column": "name"},
        }
    )
    edge = document.edges[0].model_copy(update={"to_port": "items"})
    document = document.model_copy(update={"nodes": (first, node), "edges": (edge,)})
    view = view_of(document, "view-out")
    pane = GraphPresentationViewPane(
        id="out-pane",
        source=GraphPresentationViewPaneSourceDecisionQueue(node_id=node.id),
        filters=(ArtifactValueFilter(column="pop", op="gt", value=1097),),
    )

    render = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        document=document,
        view=view,
        pane=pane,
        width=640,
        height=480,
        instance_results=FakeRuns({"a": table_result()}),
    )

    assert isinstance(render.meta, PaneRenderMeta)
    assert render.meta.content_kind == "table"
    assert render.meta.summary == "2 rows"
